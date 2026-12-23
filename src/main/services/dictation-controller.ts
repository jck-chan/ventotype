import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  activeMode,
  DictationError,
  DictationState,
  HistoryChunkStage,
  RecordOptions,
  resolveCleanupModel,
  resolveTranscriptionModel,
  Settings,
  TextReplacementSet
} from '@shared/types';
import { applyTextReplacements } from '@shared/text-replacements';
import { Transcriber } from './transcriber';
import { Typer } from './typer';
import { HistoryStore } from './history-store';
import { log } from './logger';

function runReplacementPhase(text: string, sets: TextReplacementSet[], afterCleanup: boolean): string {
  for (const set of sets) {
    if (set.enabled && Boolean(set.afterCleanup) === afterCleanup) {
      text = applyTextReplacements(text, set.replacements);
    }
  }
  return text;
}

type ControllerEvents = {
  stateChanged: (state: DictationState, message?: string) => void;
  errorChanged: (error: DictationError) => void;
  requestRecord: (options: RecordOptions) => void;
  requestStopRecord: () => void;
  requestCancelRecord: () => void;
};

export class DictationController extends EventEmitter {
  private state: DictationState = 'idle';
  private lastError: DictationError | null = null;
  /** Live only while a transcription/cleanup request is in flight, so cancel can abort it. */
  private transcribeAbort: AbortController | null = null;

  constructor(
    private readonly transcriber: Transcriber,
    private readonly typer: Typer,
    private readonly getSettings: () => Settings,
    private readonly historyStore?: HistoryStore
  ) {
    super();
  }

  get currentState(): DictationState {
    return this.state;
  }

  /** Most recent failure, or null if nothing has failed since launch. */
  get lastDictationError(): DictationError | null {
    return this.lastError;
  }

  /** Dismissed from Settings: forget the failure so reopening the window stays clean. */
  clearLastError(): void {
    this.lastError = null;
  }

  /** Toggle shortcut: idle → recording, recording → stop, everything else ignored. */
  toggle(): void {
    if (this.state === 'idle') {
      this.setState('recording');
      this.transcriber.warmUp();
      const settings = this.getSettings();
      this.emit('requestRecord', {
        audioFormat: settings.audioFormat,
        useBuiltInMicOnly: settings.useBuiltInMicOnly
      });
    } else if (this.state === 'recording') {
      this.emit('requestStopRecord');
    }
  }

  /**
   * Cancel shortcut: drop the take and go back to idle. While recording that
   * means discarding the audio before it's ever sent; while transcribing it
   * aborts the request in flight, so a slow endpoint doesn't have to be waited
   * out. (Contrast: toggle while recording finishes the take and transcribes it.)
   * Typing is left alone — by then the text is already going into the app.
   */
  cancel(): void {
    if (this.state === 'recording') {
      this.emit('requestCancelRecord');
      this.setState('idle');
    } else if (this.state === 'transcribing') {
      log.info('[dictation] transcription cancelled');
      this.transcribeAbort?.abort();
      this.setState('idle');
    }
  }

  async handleAudio(audio: ArrayBuffer, mimeType: string, durationMs?: number): Promise<void> {
    if (this.state !== 'recording') return;
    const settings = this.getSettings();
    const mode = activeMode(settings);
    const transcriptionModel = resolveTranscriptionModel(settings, mode);
    if (!mode || !transcriptionModel) {
      const message = !mode
        ? 'No active mode configured.'
        : 'No transcription model selected for the active mode.';
      log.error('[dictation]', message);
      this.setState('error', message);
      setTimeout(() => {
        if (this.state === 'error') this.setState('idle');
      }, 2500);
      return;
    }
    const cleanupModel = resolveCleanupModel(settings, mode);
    this.setState('transcribing');
    const abort = new AbortController();
    this.transcribeAbort = abort;

    const createdAt = Date.now();
    const chunkId = randomUUID();
    const audioDurationMs = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0
      ? Math.round(durationMs)
      : undefined;
    let transcriptionStage: HistoryChunkStage | null = null;
    let cleanupStage: HistoryChunkStage | null = null;

    const recordHistory = (status: 'completed' | 'failed', finalText: string, error?: string): void => {
      if (!this.historyStore) return;
      try {
        this.historyStore.save({
          createdAt,
          status,
          source: 'dictation',
          modeId: mode.id,
          modeName: mode.name,
          transcriptionModelId: transcriptionModel.id,
          transcriptionModelName: transcriptionModel.name,
          ...(cleanupModel ? { cleanupModelId: cleanupModel.id, cleanupModelName: cleanupModel.name } : {}),
          audio: {
            buffer: audio,
            mimeType,
            ...(audioDurationMs !== undefined ? { durationMs: audioDurationMs } : {})
          },
          chunks: [
            {
              id: chunkId,
              startMs: 0,
              endMs: audioDurationMs ?? 0,
              transcription: transcriptionStage,
              cleanup: cleanupStage
            }
          ],
          finalText,
          ...(error ? { error } : {})
        });
      } catch (err) {
        log.error('[history] failed to save dictation entry', err);
      }
    };

    try {
      const transcriptionStartedAt = Date.now();
      const transcribed = await this.transcriber.transcribe(
        { audio, mimeType },
        transcriptionModel,
        { signal: abort.signal, throwOnError: true }
      );
      const transcriptionEndedAt = Date.now();
      // A cancel that landed while the reply was on the wire: cancel() already
      // put us back to idle, so don't type what came back.
      if (abort.signal.aborted) return;
      transcriptionStage = {
        startedAt: transcriptionStartedAt,
        endedAt: transcriptionEndedAt,
        text: transcribed.text,
        rawResponse: transcribed.raw
      };

      let text = transcribed.text;
      if (!text) {
        recordHistory('completed', '');
        this.setState('idle');
        return;
      }

      text = runReplacementPhase(text, settings.textReplacementSets, false);
      if (!text) {
        recordHistory('completed', '');
        this.setState('idle');
        return;
      }

      if (cleanupModel) {
        const cleanupStartedAt = Date.now();
        const cleaned = await this.transcriber.cleanText(
          text,
          cleanupModel,
          { signal: abort.signal, throwOnError: true }
        );
        const cleanupEndedAt = Date.now();
        if (abort.signal.aborted) return;
        cleanupStage = {
          startedAt: cleanupStartedAt,
          endedAt: cleanupEndedAt,
          text: cleaned.text,
          rawResponse: cleaned.raw
        };
        text = cleaned.text;
        if (!text) {
          recordHistory('completed', '');
          this.setState('idle');
          return;
        }
      }

      text = runReplacementPhase(text, settings.textReplacementSets, true);
      if (!text) {
        recordHistory('completed', '');
        this.setState('idle');
        return;
      }

      recordHistory('completed', text);
      this.setState('typing');
      await this.typer.type(text, { applyReplacements: false });
      this.setState('idle');
    } catch (err) {
      if (abort.signal.aborted) return; // cancelled on purpose — not a failure to report
      const message = (err as Error).message || 'Dictation failed.';
      log.error('[dictation]', err);
      recordHistory('failed', '', message);
      this.setState('error', message);
      setTimeout(() => {
        if (this.state === 'error') this.setState('idle');
      }, 2500);
    } finally {
      this.transcribeAbort = null;
    }
  }

  handleRecordError(message: string): void {
    log.error('[dictation] recorder error:', message);
    this.setState('error', message);
    setTimeout(() => {
      if (this.state === 'error') this.setState('idle');
    }, 2500);
  }

  on<K extends keyof ControllerEvents>(event: K, listener: ControllerEvents[K]): this {
    return super.on(event, listener);
  }

  private setState(next: DictationState, message?: string): void {
    this.state = next;

    // The overlay only shows an error for a couple of seconds, so hold onto it
    // for Settings to display after the fact.
    if (next === 'error' && message) {
      this.lastError = { message, at: Date.now() };
      this.emit('errorChanged', this.lastError);
    }

    this.emit('stateChanged', next, message);
  }
}
