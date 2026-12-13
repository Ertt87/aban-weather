// Backward-compatible exports for v4 tools. The running app imports station.js directly.
export * from './station.js';
export { buildDynamicReferenceDataset } from './reference.js';
import { buildDynamicReferenceDataset } from './reference.js';

export const REFERENCE_DATASET = buildDynamicReferenceDataset();
