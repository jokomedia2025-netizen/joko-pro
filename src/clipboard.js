const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { PROMPT_GENDER, PROMPT_SUMMARY } = require('./prompts');
const { resolvePython } = require('./python');

function sanitizeFilename(name) {
  return name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim() || 'video';
}

function runPython(scriptPath, args, rootDir) {
  const py = resolvePython('clipboard', rootDir);
  return new Promise((resolve, reject) => {
    execFile(
      py.exe,
      [scriptPath, ...args],
      { windowsHide: true, env: py.env, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr || err.message || 'Clipboard helper failed').trim()));
          return;
        }
        resolve((stdout || '').trim());
      }
    );
  });
}

async function copyVideoAndPromptToClipboard({ videoPath, mode, rootDir }) {
  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error('Video file not found on disk.');
  }

  const promptsDir = path.join(rootDir, 'temp', 'prompts');
  fs.mkdirSync(promptsDir, { recursive: true });

  const baseName = sanitizeFilename(path.parse(videoPath).name);
  const isGender = mode === 'gender';
  const promptText = isGender ? PROMPT_GENDER : PROMPT_SUMMARY;
  const suffix = isGender ? '_Prompt_Gender.txt' : '_Prompt_Summary.txt';
  const promptPath = path.join(promptsDir, `${baseName}${suffix}`);

  // UTF-8 with BOM so Windows / browsers / editors render Khmer cleanly
  fs.writeFileSync(promptPath, '\uFEFF' + promptText, 'utf8');

  const helperScript = path.join(rootDir, 'scripts', 'set_clipboard_files.py');
  await runPython(helperScript, [videoPath, promptPath], rootDir);

  return { videoPath, promptPath, mode };
}

module.exports = {
  copyVideoAndPromptToClipboard,
  sanitizeFilename,
};
