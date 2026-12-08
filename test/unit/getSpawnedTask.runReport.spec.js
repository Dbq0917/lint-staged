import { exec } from 'tinyexec'
import { beforeEach, describe, it, vi } from 'vitest'

import { getSpawnedTask } from '../../lib/getSpawnedTask.js'
import { CommandStatus } from '../../lib/runReport.js'
import { getInitialState } from '../../lib/state.js'

vi.mock('tinyexec', () => ({
  exec: vi.fn().mockReturnValue({
    async *[Symbol.asyncIterator]() {
      yield 'test'
    },
  }),
}))

vi.mock('../../lib/killSubprocesses.js', () => ({
  killSubProcesses: vi.fn(),
}))

const reportEntry = { config: '.lintstagedrc.json', glob: '*.js' }

const getContext = () => {
  const ctx = getInitialState()
  ctx.runReport = {
    groups: new Map(),
    path: '/repo/.git/lint-staged/run-report-test.json',
    runId: 'test',
    startedAt: new Date(0).toISOString(),
  }
  return ctx
}

describe('getSpawnedTask run report', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('records a successful command with duration and attribution', async ({ expect }) => {
    vi.mocked(exec).mockReturnValueOnce({
      exitCode: 0,
      async *[Symbol.asyncIterator]() {
        yield 'ok'
      },
    })

    const ctx = getContext()
    const taskFn = getSpawnedTask({
      abortController: new AbortController(),
      command: 'eslint --fix',
      files: ['test.js'],
      reportEntry,
    })

    await taskFn(ctx)

    const group = ctx.runReport.groups.get('.lintstagedrc.json')
    const [recorded] = group.globs.get('*.js').commands

    expect(recorded).toMatchObject({
      command: 'eslint --fix',
      exitCode: 0,
      files: ['test.js'],
      status: CommandStatus.SUCCESS,
    })
    expect(recorded.durationMs).toEqual(expect.any(Number))
  })

  it('records a failed command and still throws', async ({ expect }) => {
    vi.mocked(exec).mockReturnValueOnce({
      exitCode: 1,
      async *[Symbol.asyncIterator]() {
        yield 'bad'
      },
    })

    const ctx = getContext()
    const taskFn = getSpawnedTask({
      abortController: new AbortController(),
      command: 'mock-fail-linter',
      files: ['test.js'],
      reportEntry,
    })

    await expect(taskFn(ctx)).rejects.toThrow('mock-fail-linter [FAILED]')

    const [recorded] = ctx.runReport.groups.get('.lintstagedrc.json').globs.get('*.js').commands
    expect(recorded).toMatchObject({
      command: 'mock-fail-linter',
      exitCode: 1,
      status: CommandStatus.FAILED,
    })
  })

  it('records a killed command with its signal', async ({ expect }) => {
    vi.mocked(exec).mockReturnValueOnce({
      process: {
        signalCode: 'SIGKILL',
        kill: vi.fn(),
      },
      async *[Symbol.asyncIterator]() {
        yield 'test'
      },
    })

    const ctx = getContext()
    const taskFn = getSpawnedTask({
      abortController: new AbortController(),
      command: 'mock-killed-linter',
      files: ['test.js'],
      reportEntry,
    })

    await expect(taskFn(ctx)).rejects.toThrow('mock-killed-linter [SIGKILL]')

    const [recorded] = ctx.runReport.groups.get('.lintstagedrc.json').globs.get('*.js').commands
    expect(recorded).toMatchObject({
      command: 'mock-killed-linter',
      signal: 'SIGKILL',
      status: CommandStatus.KILLED,
    })
  })

  it('records a spawn error without throwing away the run', async ({ expect }) => {
    vi.mocked(exec).mockReturnValueOnce({
      // oxlint-disable-next-line require-yield
      async *[Symbol.asyncIterator]() {
        throw Object.assign(new Error('Oops'), { code: 'ENOENT' })
      },
    })

    const ctx = getContext()
    const taskFn = getSpawnedTask({
      abortController: new AbortController(),
      command: 'cmd-not-found',
      files: ['test.js'],
      reportEntry,
    })

    await expect(taskFn(ctx)).rejects.toThrow('cmd-not-found [ENOENT]')

    const [recorded] = ctx.runReport.groups.get('.lintstagedrc.json').globs.get('*.js').commands
    expect(recorded).toMatchObject({
      command: 'cmd-not-found',
      error: 'Oops',
      signal: 'ENOENT',
      status: CommandStatus.SPAWN_ERROR,
    })
  })

  it('records a spawn error without a code as a plain failure', async ({ expect }) => {
    vi.mocked(exec).mockReturnValueOnce({
      // oxlint-disable-next-line require-yield
      async *[Symbol.asyncIterator]() {
        throw new Error('Oops')
      },
    })

    const ctx = getContext()
    const taskFn = getSpawnedTask({
      abortController: new AbortController(),
      command: 'cmd-without-code',
      files: ['test.js'],
      reportEntry,
    })

    await expect(taskFn(ctx)).rejects.toThrow('cmd-without-code [FAILED]')

    const [recorded] = ctx.runReport.groups.get('.lintstagedrc.json').globs.get('*.js').commands
    expect(recorded).toMatchObject({
      command: 'cmd-without-code',
      error: 'Oops',
      status: CommandStatus.SPAWN_ERROR,
    })
    expect(recorded).not.toHaveProperty('signal')
  })

  it('coerces non-Error spawn failures into an error message', async ({ expect }) => {
    vi.mocked(exec).mockReturnValueOnce({
      // oxlint-disable-next-line require-yield
      async *[Symbol.asyncIterator]() {
        throw 'plain string failure'
      },
    })

    const ctx = getContext()
    const taskFn = getSpawnedTask({
      abortController: new AbortController(),
      command: 'cmd-throws-string',
      files: ['test.js'],
      reportEntry,
    })

    await expect(taskFn(ctx)).rejects.toThrow('cmd-throws-string [FAILED]')

    const [recorded] = ctx.runReport.groups.get('.lintstagedrc.json').globs.get('*.js').commands
    expect(recorded).toMatchObject({
      command: 'cmd-throws-string',
      error: 'plain string failure',
      status: CommandStatus.SPAWN_ERROR,
    })
  })

  it('records commands without a report attached to the context', async ({ expect }) => {
    vi.mocked(exec).mockReturnValueOnce({
      exitCode: 0,
      async *[Symbol.asyncIterator]() {
        yield 'ok'
      },
    })

    const taskFn = getSpawnedTask({
      abortController: new AbortController(),
      command: 'eslint',
      files: ['test.js'],
      reportEntry,
    })

    await expect(taskFn()).resolves.toBeUndefined()
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('works without report attribution metadata', async ({ expect }) => {
    vi.mocked(exec).mockReturnValueOnce({
      exitCode: 0,
      async *[Symbol.asyncIterator]() {
        yield 'ok'
      },
    })

    const ctx = getContext()
    const taskFn = getSpawnedTask({
      abortController: new AbortController(),
      command: 'eslint',
      files: ['test.js'],
    })

    await expect(taskFn(ctx)).resolves.toBeUndefined()

    const [recorded] = ctx.runReport.groups.get(undefined).globs.get(undefined).commands
    expect(recorded.command).toBe('eslint')
  })

  it('records success without optional exit code metadata when absent', async ({ expect }) => {
    vi.mocked(exec).mockReturnValueOnce({
      async *[Symbol.asyncIterator]() {
        yield 'ok'
      },
    })

    const ctx = getContext()
    const taskFn = getSpawnedTask({
      abortController: new AbortController(),
      command: 'eslint',
      files: ['test.js'],
      reportEntry,
    })

    await expect(taskFn(ctx)).resolves.toBeUndefined()

    const [recorded] = ctx.runReport.groups.get('.lintstagedrc.json').globs.get('*.js').commands
    expect(recorded).toMatchObject({ command: 'eslint', status: CommandStatus.SUCCESS })
    expect(recorded).not.toHaveProperty('exitCode')
  })
})
