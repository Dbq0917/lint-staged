import fs from 'node:fs'
import path from 'node:path'

import { afterEach, describe, it, vi } from 'vitest'

import {
  CommandStatus,
  createRunReport,
  recordCommand,
  writeRunReport,
} from '../../lib/runReport.js'
import { createTempDir } from '../__utils__/createTempDir.js'

describe('runReport', () => {
  /** @type {string} */
  let cwd

  afterEach(async () => {
    if (cwd) await fs.promises.rm(cwd, { force: true, recursive: true })
  })

  it('groups commands by config and glob', async ({ expect }) => {
    cwd = await createTempDir()
    const report = createRunReport({ gitConfigDir: path.join(cwd, '.git'), runId: 'abcd1234' })

    recordCommand(report, {
      command: 'eslint --fix',
      config: '.lintstagedrc.json',
      durationMs: 12,
      exitCode: 0,
      files: ['a.js'],
      glob: '*.js',
      status: CommandStatus.SUCCESS,
    })
    recordCommand(report, {
      command: 'prettier --write',
      config: '.lintstagedrc.json',
      durationMs: 8,
      exitCode: 1,
      files: ['b.js'],
      glob: '*.js',
      status: CommandStatus.FAILED,
    })
    recordCommand(report, {
      command: 'oxfmt',
      config: 'package.json',
      durationMs: 4,
      files: ['c.ts'],
      glob: '*.ts',
      status: CommandStatus.SUCCESS,
    })

    writeRunReport(report, { conclusion: 'failed', durationMs: 30, errors: ['Symbol(TaskError)'] })

    const written = JSON.parse(
      await fs.promises.readFile(path.join(cwd, '.git/lint-staged/run-report-abcd1234.json'), {
        encoding: 'utf-8',
      })
    )

    expect(written).toMatchObject({
      conclusion: 'failed',
      durationMs: 30,
      errors: ['Symbol(TaskError)'],
      runId: 'abcd1234',
    })
    expect(written.startedAt).toEqual(expect.any(String))
    expect(written.configs).toHaveLength(2)
    expect(written.configs[0]).toMatchObject({
      config: '.lintstagedrc.json',
      globs: [
        {
          commands: [
            { command: 'eslint --fix', durationMs: 12, status: 'success' },
            { command: 'prettier --write', durationMs: 8, exitCode: 1, status: 'failed' },
          ],
          glob: '*.js',
        },
      ],
    })
    expect(written.configs[1].globs[0].commands[0].files).toEqual(['c.ts'])
  })

  it('omits optional exit code, signal and error fields unless present', async ({ expect }) => {
    cwd = await createTempDir()
    const report = createRunReport({ gitConfigDir: path.join(cwd, '.git'), runId: 'efgh5678' })

    recordCommand(report, {
      command: 'node fail.js',
      config: '.lintstagedrc.json',
      durationMs: 5,
      error: 'spawn ENOENT',
      files: [],
      glob: '*.js',
      status: CommandStatus.SPAWN_ERROR,
    })

    writeRunReport(report, { conclusion: 'failed', durationMs: 5, errors: [] })

    const written = JSON.parse(
      await fs.promises.readFile(path.join(cwd, '.git/lint-staged/run-report-efgh5678.json'), {
        encoding: 'utf-8',
      })
    )

    const command = written.configs[0].globs[0].commands[0]
    expect(command).toEqual({
      command: 'node fail.js',
      durationMs: 5,
      error: 'spawn ENOENT',
      files: [],
      status: 'spawn-error',
    })
    expect(command).not.toHaveProperty('exitCode')
    expect(command).not.toHaveProperty('signal')
  })

  it('writes atomically and leaves no temporary files', async ({ expect }) => {
    cwd = await createTempDir()
    const report = createRunReport({ gitConfigDir: path.join(cwd, '.git'), runId: 'ijkl9012' })

    writeRunReport(report, { conclusion: 'success', durationMs: 1, errors: [] })

    const entries = await fs.promises.readdir(path.join(cwd, '.git/lint-staged'))
    expect(entries).toEqual(['run-report-ijkl9012.json'])
  })

  it('does not throw when the report cannot be written', async ({ expect }) => {
    cwd = await createTempDir()
    const blockedPath = path.join(cwd, '.git', 'lint-staged')
    await fs.promises.mkdir(path.dirname(blockedPath), { recursive: true })
    // A regular file in place of the report directory makes every write fail.
    await fs.promises.writeFile(blockedPath, 'blocked')

    const report = createRunReport({ gitConfigDir: path.join(cwd, '.git'), runId: 'mnop3456' })

    expect(() =>
      writeRunReport(report, { conclusion: 'success', durationMs: 1, errors: [] })
    ).not.toThrow()

    const gitEntries = await fs.promises.readdir(path.join(cwd, '.git'))
    expect(gitEntries.filter((entry) => entry.endsWith('.tmp'))).toEqual([])
  })

  it('records nothing when no report is attached to the run', async ({ expect }) => {
    const spy = vi.spyOn(Map.prototype, 'set')

    expect(() =>
      recordCommand(undefined, {
        command: 'eslint',
        config: 'config',
        durationMs: 1,
        files: [],
        glob: '*.js',
        status: CommandStatus.SUCCESS,
      })
    ).not.toThrow()
    expect(() =>
      writeRunReport(undefined, { conclusion: 'success', durationMs: 1, errors: [] })
    ).not.toThrow()
    expect(spy).not.toHaveBeenCalled()

    spy.mockRestore()
  })

  it('swallows errors while recording a command', async ({ expect }) => {
    const brokenReport = {
      groups: {
        get() {
          throw new Error('broken')
        },
      },
    }

    expect(() =>
      recordCommand(brokenReport, {
        command: 'eslint',
        config: 'config',
        durationMs: 1,
        files: [],
        glob: '*.js',
        status: CommandStatus.SUCCESS,
      })
    ).not.toThrow()
  })
})
