import type { Migration } from '../types';
import { baseline } from './001-baseline';
import { renameTranscribeEndpointTypes } from './002-rename-transcribe-endpoint-types';
import { mergeOpenRouterTranscribeType } from './003-merge-openrouter-transcribe-type';
import { assignProfileUuids } from './004-assign-profile-uuids';
import { moveTextReplacementsToFiles } from './005-text-replacement-files';
import { splitProfilesIntoModesAndModels } from './006-modes-and-models';
import { extractProviders } from './007-extract-providers';

export const MIGRATIONS: Migration[] = [
  baseline,
  renameTranscribeEndpointTypes,
  mergeOpenRouterTranscribeType,
  assignProfileUuids,
  moveTextReplacementsToFiles,
  splitProfilesIntoModesAndModels,
  extractProviders
];
