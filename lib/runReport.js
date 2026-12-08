import fs from 'node:fs'
import path from 'node:path'

import { createDebug } from './debug.js'

const debugLog = createDebug('lint-staged:runReport')

/**
 * Statuses a single spawned command can end in.
 */
export const CommandStatus = {
  FAILED: 'failed',
  KILLED: 'killed',
  SPAWN_ERROR: 'spawn-error',
  SUCCESS: 'success',
}

/**
 * Create an in-memory report for a single lint-staged run.
 *
 * The report is grouped by config, glob and command. Every spawned command
 * records its duration and outcome, including commands that fail or get
 * killed when the commit is prevented.
 *
 * @param {object} options
 * @param {string} options.gitConfigDir - Absolute path of the `.git` directory
 * @param {string} options.runId - Unique id of the current run
 * @returns {{
 *   groups: Map<string, {
 *     config: string,
 *     globs: Map<string, { glob: string, commands: object[] }>
 *   }>,
 *   path: string,
 *   runId: string,
 *   startedAt: string,
 * }}
 */
export const createRunReport = ({ gitConfigDir, runId }) => ({
  runId,
  startedAt: new Date().toISOString(),
  groups: new Map(),
  path: path.join(gitConfigDir, 'lint-staged', `run-report-${runId}.json`),
})

/**
 * Record the outcome of a single spawned command.
 *
 * Recording is best-effort and never throws, so it cannot affect the run.
 *
 * @param {ReturnType<typeof createRunReport>} report
 * @param {object} entry
 * @param {string} entry.config - Name of the configuration the command belongs to
 * @param {string} entry.glob - Matching glob pattern inside the configuration
 * @param {string} entry.command - Command that was spawned, without the appended files
 * @param {string[]} entry.files - Filepaths appended to the command
 * @param {string} entry.status - One of `CommandStatus`
 * @param {number} entry.durationMs - Wall-clock duration in milliseconds
 * @param {number} [entry.exitCode] - Exit code of the process, when available
 * @param {string} [entry.signal] - Signal that terminated the process, when any
 * @param {string} [entry.error] - Error message when the command failed to spawn
 */
export const recordCommand = (report, entry) => {
  if (!report) return

  try {
    let group = report.groups.get(entry.config)
    if (!group) {
      group = { config: entry.config, globs: new Map() }
      report.groups.set(entry.config, group)
    }

    let globGroup = group.globs.get(entry.glob)
    if (!globGroup) {
      globGroup = { glob: entry.glob, commands: [] }
      group.globs.set(entry.glob, globGroup)
    }

    globGroup.commands.push({
      command: entry.command,
      durationMs: entry.durationMs,
      ...(entry.error ? { error: entry.error } : {}),
      ...(entry.exitCode !== undefined ? { exitCode: entry.exitCode } : {}),
      files: entry.files,
      ...(entry.signal ? { signal: entry.signal } : {}),
      status: entry.status,
    })
  } catch (error) {
    debugLog('Failed to record command in run report:')
    debugLog(error)
  }
}

/**
 * Serialize the in-memory report into a plain object written to disk.
 *
 * @param {ReturnType<typeof createRunReport>} report
 * @param {object} result
 * @param {string} result.conclusion - Overall outcome of the run
 * @param {number} result.durationMs - Total wall-clock duration in milliseconds
 * @param {string[]} result.errors - Symbols of errors collected during the run
 */
const serializeReport = (report, { conclusion, durationMs, errors }) => ({
  conclusion,
  configs: Array.from(report.groups.values(), (group) => ({
    config: group.config,
    globs: Array.from(group.globs.values(), (globGroup) => ({
      commands: globGroup.commands,
      glob: globGroup.glob,
    })),
  })),
  durationMs,
  errors,
  runId: report.runId,
  startedAt: report.startedAt,
})

/**
 * Persist the run report after the cleanup chain has finished.
 *
 * The report lives next to the per-run temporary directory under
 * `.git/lint-staged/`, so it is never part of the backup stash and never
 * changes the amount of staged changes. It is first written to a temporary
 * file and then renamed into place atomically.
 *
 * Any failure is swallowed on purpose: when the report cannot be written,
 * the original run conclusion must remain unchanged.
 *
 * @param {ReturnType<typeof createRunReport>} report
 * @param {object} result
 * @param {string} result.conclusion - Overall outcome of the run
 * @param {number} result.durationMs - Total wall-clock duration in milliseconds
 * @param {string[]} result.errors - Symbols of errors collected during the run
 */
export const writeRunReport = (report, result) => {
  if (!report) return

  const directory = path.dirname(report.path)
  const temporaryPath = path.join(directory, `.run-report-${report.runId}.${process.pid}.tmp`)

  try {
    fs.mkdirSync(directory, { recursive: true })

    fs.writeFileSync(temporaryPath, JSON.stringify(serializeReport(report, result), null, 2))
    fs.renameSync(temporaryPath, report.path)

    debugLog('Wrote run report to `%s`', report.path)
  } catch (error) {
    try {
      fs.rmSync(temporaryPath, { force: true })
    } catch {}

    debugLog('Failed to write run report:')
    debugLog(error)
  }
}
