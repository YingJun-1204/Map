import { buildIndex } from './clusterIndex.js';

self.onmessage = ({ data }) => {
  const levels = buildIndex(data);
  self.postMessage(levels, levels.filter(Boolean).map(level => level.buffer));
};
