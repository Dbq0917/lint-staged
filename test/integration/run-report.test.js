import fs from 'node:fs/promises'
import path from 'node:path'

import makeConsoleMock from 'consolemock'
import { describe, test } from 'vitest'

import lintStaged from '../../lib/index.js'
import { withGitIntegration } from './__utils__/withGitIntegration.js'

const readRunReports = async (cwd) => {
  const directory = path.join(cwd, '.git', 'lint-staged')
  const entries = await fs.readdir(directory)

  return Promise.all(
    entries
      .filter((entry) => entry.startsWith('run-report-'))
      .map((entry) => fs.readFile(path.join(directory, entry), 'utf-8').then(JSON.parse))
  )
}

describe('run report', () => {
  test(
    'writes a report after a successful run',
    withGitIntegration(async ({ cwd, execGit, expect, writeFile }) => {
      await writeFile('.lintstagedrc.json', JSON.stringify({ '*.js': 'node -e "process.exit(0)"' }))
      await writeFile('test.js', 'const test = true\n')
      await execGit(['add', 'test.js'])

      const passed = await lintStaged({ cwd }, makeConsoleMock())
      expect(passed).toBe(true)

      const [report] = await readRunReports(cwd)

      expect(report.conclusion).toBe('success')
      expect(report.configs).toHaveLength(1)
      expect(report.configs[0].config).toBe('.lintstagedrc.json')
      expect(report.configs[0].globs).toEqual([
        {
          commands: [
            expect.objectContaining({
              command: 'node -e "process.exit(0)"',
              durationMs: expect.any(Number),
              exitCode: 0,
              files: [path.join(cwd, 'test.js')],
              status: 'success',
            }),
          ],
          glob: '*.js',
        },
      ])
      expect(report.durationMs).toEqual(expect.any(Number))
      expect(report.startedAt).toEqual(expect.any(String))
    })
  )

  test(
    'keeps the report when a task failure blocks the commit and the state is reverted',
    withGitIntegration(async ({ cwd, execGit, expect, writeFile }) => {
      await writeFile('.lintstagedrc.json', JSON.stringify({ '*.js': 'node -e "process.exit(1)"' }))
      await writeFile('test.js', 'const test = true\n')
      await execGit(['add', 'test.js'])
      const statusBefore = await execGit(['status'])

      const passed = await lintStaged({ cwd }, makeConsoleMock())
      expect(passed).toBe(false)

      // The working tree is reverted to the original state
      expect(await execGit(['status'])).toEqual(statusBefore)
      expect(await execGit(['rev-list', '--count', 'HEAD'])).toEqual('1')

      const [report] = await readRunReports(cwd)

      expect(report.conclusion).toBe('failed')
      expect(report.errors).toContain('Symbol(TaskError)')
      expect(report.configs[0].globs[0].commands[0]).toMatchObject({
        command: 'node -e "process.exit(1)"',
        exitCode: 1,
        status: 'failed',
      })

      // No temporary files are left next to the report
      const entries = await fs.readdir(path.join(cwd, '.git', 'lint-staged'))
      expect(entries.filter((entry) => entry.endsWith('.tmp'))).toEqual([])
    })
  )

  test(
    'does not include the report file in the staged changes',
    withGitIntegration(async ({ cwd, execGit, expect, writeFile }) => {
      await writeFile('.lintstagedrc.json', JSON.stringify({ '*.js': 'node -e "process.exit(0)"' }))
      await writeFile('test.js', 'const test = true\n')
      await execGit(['add', '.'])
      const stagedFilesBefore = (await execGit(['diff', '--cached', '--name-only']))
        .split('\n')
        .filter(Boolean)
        .sort()

      await lintStaged({ cwd }, makeConsoleMock())

      const stagedFiles = (await execGit(['diff', '--cached', '--name-only']))
        .split('\n')
        .filter(Boolean)
        .sort()
      expect(stagedFiles).toEqual(stagedFilesBefore)

      // The report stays outside of git's view entirely
      const untracked = await execGit(['status', '--porcelain'])
      expect(untracked).not.toContain('run-report')
    })
  )

  test(
    'keeps config and glob attribution intact inside every report',
    withGitIntegration(async ({ cwd, execGit, expect, writeFile }) => {
      await writeFile(
        '.lintstagedrc.json',
        JSON.stringify({
          '*.js': 'node -e "setTimeout(() => {}, 20)"',
          '*.txt': 'node -e "setTimeout(() => {}, 20)"',
        })
      )
      await writeFile('test.js', 'const test = true\n')
      await writeFile('test.txt', 'text\n')
      await execGit(['add', '.'])

      await lintStaged({ cwd, concurrent: false }, makeConsoleMock())

      const reports = await readRunReports(cwd)
      expect(reports).toHaveLength(1)

      const [report] = reports
      expect(report.conclusion).toBe('success')
      const globs = report.configs[0].globs.map((glob) => glob.glob).sort()
      expect(globs).toEqual(['*.js', '*.txt'])
      for (const glob of report.configs[0].globs) {
        for (const command of glob.commands) {
          expect(command.status).toBe('success')
          expect(command.files).toHaveLength(1)
        }
      }
    })
  )
})
