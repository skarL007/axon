import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'node:path';

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ execFile: execFileMock, default: { execFile: execFileMock } }));

import { createWslExecutor } from './localServer';
import { getProcessCommand } from './activityDetector';

describe('createWslExecutor', () => {
  beforeEach(() => {
    execFileMock.mockReset();
  });

  it('runs absolute System32 wsl.exe on Windows with the argv as given, no shell, and asks for UTF-8 output', async () => {
    let seenEnv: NodeJS.ProcessEnv | undefined;
    execFileMock.mockImplementation(
      (file: string, args: string[], options: { env?: NodeJS.ProcessEnv }, callback: (e: Error | null, out: Buffer, err: Buffer) => void) => {
        seenEnv = options.env;
        if (process.platform === 'win32') {
          const expected = path.win32.join(process.env['SystemRoot'] ?? process.env['WINDIR'] ?? 'C:\\Windows', 'System32', 'wsl.exe');
          expect(file.toLowerCase()).toBe(expected.toLowerCase());
        } else {
          expect(file).toBe('wsl.exe');
        }
        expect(args).toEqual(['--list', '--running', '--quiet']);
        expect(options).not.toHaveProperty('shell');
        callback(null, Buffer.from('axon-wsl\n', 'utf8'), Buffer.alloc(0));
        return { stdin: { on: () => undefined, end: () => undefined } };
      },
    );
    const result = await createWslExecutor()(['--list', '--running', '--quiet'], { timeoutMs: 1000 });
    expect(result).toEqual({ code: 0, stdout: 'axon-wsl\n', stderr: '' });
    expect(seenEnv?.WSL_UTF8).toBe('1');
  });

  it('still decodes UTF-16LE for a wsl.exe that ignores the variable', async () => {
    execFileMock.mockImplementation(
      (_file: string, _args: string[], _options: unknown, callback: (e: Error | null, out: Buffer, err: Buffer) => void) => {
        callback(null, Buffer.from('axon-wsl\r\n', 'utf16le'), Buffer.alloc(0));
        return { stdin: { on: () => undefined, end: () => undefined } };
      },
    );
    const result = await createWslExecutor()(['--list'], { timeoutMs: 1000 });
    expect(result.stdout).toBe('axon-wsl\r\n');
  });

  it('rejects with wsl_unavailable when SystemRoot is invalid on Windows (prevents CWD binary planting)', async () => {
    if (process.platform !== 'win32') return;
    await expect(createWslExecutor('\\Windows')(['--list'], { timeoutMs: 1000 })).rejects.toMatchObject({
      code: 'wsl_unavailable',
    });
    expect(execFileMock).not.toHaveBeenCalled();
  });
});

describe('activityDetector getProcessCommand', () => {
  it('resolves absolute System32 tasklist.exe on Windows and returns null for invalid SystemRoot', () => {
    expect(getProcessCommand('win32', 'C:\\Windows')).toEqual({
      executable: 'C:\\Windows\\System32\\tasklist.exe',
      args: ['/fo', 'csv', '/nh'],
    });
    expect(getProcessCommand('win32', '')).toBeNull();
    expect(getProcessCommand('win32', '\\Windows')).toBeNull();
  });
});
