'use strict';

/**
 * Extracts and parses a balanced JSON object following a target marker from raw string content.
 * 
 * @param {string} text - The input HTML or string stream containing embedded JSON.
 * @param {string} marker - The string marker immediately preceding the JSON object (e.g., "_ROUTER_DATA_").
 * @returns {object} The parsed JavaScript object.
 */
function extractJson(text, marker) {
  let markerIndex = -1;

  // If searching for router data, prioritize the full assignment to skip stubs like `_ROUTER_DATA={}}}`
  if (marker.includes('ROUTER_DATA')) {
    markerIndex = text.indexOf('_ROUTER_DATA =');
    if (markerIndex < 0) markerIndex = text.indexOf('_ROUTER_DATA=');
    if (markerIndex < 0) markerIndex = text.indexOf('__MODERN_ROUTER_DATA__');
  }

  if (markerIndex < 0) {
    markerIndex = text.indexOf(marker);
  }

  if (markerIndex < 0 && marker.endsWith('_')) {
    markerIndex = text.indexOf(marker.slice(0, -1));
  }

  if (markerIndex < 0) {
    throw new Error('Marker not found: ' + marker);
  }

  let startObjIndex = text.indexOf('{', markerIndex);
  if (startObjIndex < 0) {
    throw new Error('No object start found after marker: ' + marker);
  }

  let depth = 0;
  let inString = false;
  let isEscaped = false;

  for (let i = startObjIndex; i < text.length; i++) {
    const char = text[i];

    if (inString) {
      if (isEscaped) {
        isEscaped = false;
      } else if (char === '\\') {
        isEscaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
    } else if (char === '{') {
      depth++;
    } else if (char === '}') {
      depth--;
      if (depth === 0) {
        const jsonStr = text.substring(startObjIndex, i + 1);
        return JSON.parse(jsonStr);
      }
    }
  }

  throw new Error('Unbalanced JSON object after marker: ' + marker);
}

module.exports = {
  extractJson
};