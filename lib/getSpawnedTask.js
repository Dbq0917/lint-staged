import { parseArgsStringToArgv } from 'string-argv'
import { exec } from 'tinyexec'

import { COLORS_ENABLED, dim, red } from './colors.js'
import { createDebug } from './debug.js'
import * as figures from './figures.js'
import { Signal } from './getAbortController.js'
import { killSubProcesses } from './killSubprocesses.js'
import { CommandStatus, recordCommand } from './runReport.js'
import { getInitialState } from './state.js'
import { TaskError } from './symbols.js'

const debugLog = createDebug('lint-staged:getSpawnedTask')

/**
 * Handle task console output.
 *
 * @param {string} command
 * @param {string} output
 * @param {ReturnType<typeof getInitialState>} ctx context
 * @param {keyof typeof Signal | undefined} signal
 * @param {import('tinyexec').Result} [errorResult]
 */
export const handleTaskOutput = (command, output, ctx, signal, errorResult) => {
  if (output) {
    const outputTitle = errorResult
      ? red(`${figures.error()} ${command}:`)
      : `${figures.info()} ${command}:`
    ctx.output.push([...(ctx.quiet ? [] : ['', outputTitle]), output].join('\n'))
    return
  }

  if (ctx.quiet) {
    return
  }

  if (signal === 'SIGINT') {
    ctx.output.push(red(`\n${figures.error()} Task interrupted: ${command}`))
  } else if (signal === 'SIGKILL') {
    ctx.output.push(red(`\n${figures.error()} Task killed: ${command}`))
  } else if (errorResult) {
    ctx.output.push(red(`\n${figures.error()} Task failed to spawn: ${command}`), signal)
  }
}

/**
 * Create a error output depending on process result.
 *
 * @param {string} command
 * @param {import('tinyexec').Result} result
 * @param {ReturnType<typeof getInitialState>} ctx context
 * @param {keyof typeof Signal | undefined} signal
 * @returns {Error}
 */
export const createTaskError = (command, result, ctx, signal = 'FAILED') => {
  ctx.errors.add(TaskError)
  return new Error(`${red(command)} ${dim(`[${signal}]`)}`, { cause: result })
}

const GIT_EXE_REGEXP = /^git(\.exe)?/i

/**
 * Returns the spawnable task.
 *
 * @param {Object} options
 * @param {AbortController} options.abortController
 * @param {string} options.command — the command to spawn
 * @param {string} [options.continueOnError]
 * @param {string} [options.cwd]
 * @param {String} options.topLevelDir - Current git repo top-level path
 * @param {string[]} options.files — Filepaths to run the task against
 * @param {object} [options.reportEntry] — Config and glob attribution for the run report
 * @param {Boolean} [options.verbose] — Always show task verbose
 * @returns {() => Promise<Array<string>>}
 */
export const getSpawnedTask = ({
  abortController,
  command,
  continueOnError = false,
  cwd = process.cwd(),
  files,
  reportEntry,
  topLevelDir,
  verbose = false,
}) => {
  const [cmd, ...args] = parseArgsStringToArgv(command)
  debugLog('cmd:', cmd)
  debugLog('args:', args)

  /** @type {import('tinyexec').Options}*/
  const tinyExecOptions = {
    nodeOptions: {
      // Only use topLevelDir as CWD if we are using the git binary
      // e.g `npm` should run tasks in the actual CWD
      cwd: GIT_EXE_REGEXP.test(cmd) ? topLevelDir : cwd,
      env: COLORS_ENABLED ? { FORCE_COLOR: 'true' } : { NO_COLOR: 'true' },
    },
  }

  debugLog('Tinyexec options:', tinyExecOptions)

  /** @param {ReturnType<typeof getInitialState>} ctx context */
  return async (ctx = getInitialState()) => {
    const result = exec(cmd, [...args, ...files], tinyExecOptions)
    const startedAt = Date.now()

    const finishReport = (status, extra) =>
      recordCommand(ctx.runReport, {
        ...reportEntry,
        command,
        durationMs: Date.now() - startedAt,
        files,
        status,
        ...extra,
      })

    const taskFailed = () => result.exitCode > 0 || result.process?.signalCode

    /** @type {keyof typeof Signal | undefined} */
    let signal

    abortController.signal.addEventListener(
      'abort',
      async () => {
        if (taskFailed() || !result.process) return

        signal = abortController.signal.reason
        const pid = result.process.pid
        result.process.kill(abortController.signal.reason)
        await killSubProcesses(pid)
      },
      { once: true }
    )

    let output = ''
    try {
      for await (const line of result) {
        output += line + '\n'
      }
    } catch (error) {
      /** Probably failed to spawn (ENOENT) */
      const errorSignal = (error instanceof Error && error.code) || 'FAILED'

      finishReport(CommandStatus.SPAWN_ERROR, {
        error: error instanceof Error ? error.message : String(error),
        signal: errorSignal !== 'FAILED' ? errorSignal : undefined,
      })

      if (continueOnError !== true) {
        /** Other tasks should be killed */
        abortController.abort(Signal.SIGKILL)
      }

      handleTaskOutput(command, output, ctx, errorSignal, result)
      throw createTaskError(command, result, ctx, errorSignal)
    }

    output = output.trimEnd()

    if (taskFailed()) {
      const signalCode = result.process?.signalCode ?? signal

      finishReport(signalCode ? CommandStatus.KILLED : CommandStatus.FAILED, {
        exitCode: result.exitCode,
        signal: signalCode,
      })

      if (continueOnError !== true) {
        /** Other tasks should be killed */
        abortController.abort(Signal.SIGKILL)
      }

      if (result.process?.pid) {
        await killSubProcesses(result.process.pid)
      }

      handleTaskOutput(command, output, ctx, signal, result)
      throw createTaskError(command, result, ctx, signalCode)
    }

    finishReport(CommandStatus.SUCCESS, { exitCode: result.exitCode })

    if (verbose) {
      handleTaskOutput(command, output, ctx, signal)
    }
  }
}
