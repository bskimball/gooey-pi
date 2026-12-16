import * as stylex from '@stylexjs/stylex'
import { Banner } from '@astryxdesign/core/Banner'
import { Selector } from '@astryxdesign/core/Selector'
import { TextInput } from '@astryxdesign/core/TextInput'
import { useMachine } from '@xstate/react'
import { styles as overlaysStyles } from 'apex-ui/styles/overlays.stylex'
import { styles as taskWorkflowsStyles } from 'apex-ui/styles/task-workflows.stylex'
import { basename } from '@/lib/data'
import type { HarnessId } from '@/types/api'
import { ContextExcerpt } from '../ContextExcerpt'
import { ApexButton, Modal } from '../ui'
import type { FileTreeNode } from './fileTree'
import { currentFilePreviewMachine, type FileMutationKind } from './filesPanelMachine'

const styles = stylex.create({
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
  },
  meta: {
    margin: 0,
    fontSize: 'var(--fs-meta)',
    color: 'var(--text-secondary)',
  },
  code: {
    wordBreak: 'break-all',
  },
})

export function parentDirectoryPath(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? '' : path.slice(0, slash)
}

export function normalizeRelativeInput(
  rawInput: string,
  platform?: NodeJS.Platform,
): { path: string; error: string | null } {
  const trimmed = rawInput.trim()
  if (!trimmed) return { path: '', error: null }
  if (trimmed.includes('\0')) {
    return { path: '', error: 'Path contains an invalid character.' }
  }
  const normalized = (platform === 'win32' ? trimmed.replace(/\\/g, '/') : trimmed)
    .replace(/^\/+|\/+$/g, '')
  if (!normalized) {
    return { path: '', error: 'Enter a valid file or folder name.' }
  }
  const segments = normalized.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    return { path: '', error: 'Path cannot contain empty segments, ".", or "..".' }
  }
  if (segments.some((segment) => segment.toLowerCase() === '.git')) {
    return { path: '', error: 'Cannot modify the .git directory.' }
  }
  return { path: segments.join('/'), error: null }
}

export function resolveCreateRelativePath(
  parentPath: string,
  rawInput: string,
  platform?: NodeJS.Platform,
): { path: string; error: string | null } {
  const parsed = normalizeRelativeInput(rawInput, platform)
  if (parsed.error || !parsed.path) return parsed
  return {
    path: parentPath ? `${parentPath}/${parsed.path}` : parsed.path,
    error: null,
  }
}

export function resolveRenameRelativePath(
  currentPath: string,
  rawInput: string,
  platform?: NodeJS.Platform,
): { path: string; error: string | null } {
  const parsed = normalizeRelativeInput(rawInput, platform)
  if (parsed.error || !parsed.path) return parsed
  const parent = parentDirectoryPath(currentPath)
  return {
    path: parent ? `${parent}/${parsed.path}` : parsed.path,
    error: null,
  }
}

export function ancestorDirectoryIds(
  root: string,
  relativePath: string,
  isMultiRoot: boolean,
  includeSelf = false,
): string[] {
  const ids: string[] = []
  if (isMultiRoot) ids.push(root)
  const segments = relativePath.split('/').filter(Boolean)
  const limit = includeSelf ? segments.length : Math.max(0, segments.length - 1)
  let prefix = ''
  for (let i = 0; i < limit; i += 1) {
    prefix = prefix ? `${prefix}/${segments[i]}` : segments[i]
    ids.push(`${root}\0${prefix}`)
  }
  return ids
}

// Apply the existing review modal and composer excerpt pattern to current files.
export function CurrentFilePreview({
  node,
  harness,
  onOpen,
  onClose,
}: {
  node: FileTreeNode
  harness: HarnessId
  onOpen?(path: string): void
  onClose(): void
}) {
  const [state, send] = useMachine(currentFilePreviewMachine, {
    input: { root: node.root, path: node.path, harness },
  })
  const { content, error, revision } = state.context
  return (
    <Modal
      title={`Current file: ${node.path}`}
      onClose={onClose}
      footer={
        <>
          {onOpen ? <ApexButton onClick={() => onOpen(node.fullPath)}>Open external</ApexButton> : null}
          <ApexButton onClick={onClose}>Close</ApexButton>
        </>
      }
    >
      <div className={`task-review ${stylex.props(taskWorkflowsStyles.taskReview).className ?? ''}`}>
        <p>Current checkout contents, not a saved run snapshot. Select text to attach it to the composer.</p>
        <p>
          Root: <code>{node.root}</code>
        </p>
        {error ? (
          <>
            <Banner status="error" role="alert" title={`Unable to preview file: ${error}`} />
            <ApexButton onClick={() => send({ type: 'RETRY' })}>Try again</ApexButton>
          </>
        ) : !content ? (
          <p role="status">Loading file…</p>
        ) : (
          <>
            {content.truncated ? (
              <p role="note">
                Preview truncated at 256 KiB. Only the displayed text can be selected. Open external to inspect the
                complete file.
              </p>
            ) : null}
            {content.text.length ? (
              <ContextExcerpt
                key={revision}
                source={`Current file in ${node.root}`}
                path={content.path}
                text={content.text}
                plainText
              >
                <pre className={`task-history-code ${stylex.props(taskWorkflowsStyles.taskHistoryCode).className ?? ''}`}>
                  {content.text}
                </pre>
              </ContextExcerpt>
            ) : (
              <p>This file is empty.</p>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

export function FileCreateModal({
  kind,
  roots,
  targetRoot,
  parentPath,
  value,
  error,
  submitting,
  platform,
  onRootChange,
  onChange,
  onSubmit,
  onClose,
}: {
  kind: FileMutationKind
  roots: readonly string[]
  targetRoot: string
  parentPath: string
  value: string
  error: string
  submitting: boolean
  platform?: NodeJS.Platform
  onRootChange(root: string): void
  onChange(value: string): void
  onSubmit(relativePath: string): void
  onClose(): void
}) {
  const isFile = kind === 'file'
  const resolved = resolveCreateRelativePath(parentPath, value, platform)
  const validationError = resolved.error
  const canSubmit = Boolean(resolved.path) && !validationError && !submitting
  const showRootPicker = roots.length > 1 && !parentPath
  const locationLabel = parentPath ? `${basename(targetRoot)}/${parentPath}/` : `${basename(targetRoot)}/`

  const handleSubmit = (event?: React.FormEvent) => {
    event?.preventDefault()
    if (!canSubmit) return
    onSubmit(resolved.path)
  }

  return (
    <Modal
      title={isFile ? 'New file' : 'New folder'}
      onClose={() => {
        if (!submitting) onClose()
      }}
      footer={
        <>
          <ApexButton variant="quiet" disabled={submitting} onClick={onClose}>
            Cancel
          </ApexButton>
          <ApexButton variant="primary" disabled={!canSubmit} onClick={() => handleSubmit()}>
            {submitting ? 'Creating…' : isFile ? 'Create file' : 'Create folder'}
          </ApexButton>
        </>
      }
    >
      <form {...stylex.props(styles.form)} onSubmit={handleSubmit}>
        {showRootPicker ? (
          <Selector
            label="Project folder"
            value={targetRoot}
            onChange={onRootChange}
            options={roots.map((folder) => ({ value: folder, label: basename(folder), description: folder }))}
            isDisabled={submitting}
          />
        ) : (
          <p {...stylex.props(styles.meta)}>
            Location: <code {...stylex.props(styles.code)}>{locationLabel}</code>
          </p>
        )}
        <label className={`field ${stylex.props(overlaysStyles.field).className ?? ''}`}>
          <span>{isFile ? 'File name or relative path' : 'Folder name or relative path'}</span>
          <TextInput
            label={isFile ? 'File name or relative path' : 'Folder name or relative path'}
            isLabelHidden
            hasAutoFocus
            value={value}
            onChange={onChange}
            placeholder={
              isFile
                ? parentPath
                  ? 'e.g. Component.tsx'
                  : 'e.g. src/index.ts'
                : parentPath
                  ? 'e.g. utils'
                  : 'e.g. src/utils'
            }
            isDisabled={submitting}
          />
        </label>
        {resolved.path && !validationError ? (
          <p className={`muted-copy ${stylex.props(overlaysStyles.mutedCopy).className ?? ''}`}>
            Will create <code {...stylex.props(styles.code)}>{resolved.path}</code>
          </p>
        ) : null}
        {validationError ? <Banner status="error" role="alert" title={validationError} /> : null}
        {error ? <Banner status="error" role="alert" title={error} /> : null}
      </form>
    </Modal>
  )
}

export function FileRenameModal({
  node,
  value,
  error,
  submitting,
  platform,
  onChange,
  onSubmit,
  onClose,
}: {
  node: FileTreeNode
  value: string
  error: string
  submitting: boolean
  platform?: NodeJS.Platform
  onChange(value: string): void
  onSubmit(nextPath: string): void
  onClose(): void
}) {
  const isDirectory = node.type === 'directory'
  const resolved = resolveRenameRelativePath(node.path, value, platform)
  const unchanged = resolved.path === node.path
  const canSubmit = Boolean(resolved.path) && !resolved.error && !unchanged && !submitting

  const handleSubmit = (event?: React.FormEvent) => {
    event?.preventDefault()
    if (!canSubmit) return
    onSubmit(resolved.path)
  }

  return (
    <Modal
      title={isDirectory ? 'Rename folder' : 'Rename file'}
      onClose={() => {
        if (!submitting) onClose()
      }}
      footer={
        <>
          <ApexButton variant="quiet" disabled={submitting} onClick={onClose}>
            Cancel
          </ApexButton>
          <ApexButton variant="primary" disabled={!canSubmit} onClick={() => handleSubmit()}>
            {submitting ? 'Renaming…' : 'Rename'}
          </ApexButton>
        </>
      }
    >
      <form {...stylex.props(styles.form)} onSubmit={handleSubmit}>
        <p {...stylex.props(styles.meta)}>
          Current path: <code {...stylex.props(styles.code)}>{node.path}</code>
        </p>
        <label className={`field ${stylex.props(overlaysStyles.field).className ?? ''}`}>
          <span>New name</span>
          <TextInput
            label="New name"
            isLabelHidden
            hasAutoFocus
            value={value}
            onChange={onChange}
            placeholder={node.name}
            isDisabled={submitting}
          />
        </label>
        {resolved.path && !resolved.error && !unchanged ? (
          <p className={`muted-copy ${stylex.props(overlaysStyles.mutedCopy).className ?? ''}`}>
            Will rename to <code {...stylex.props(styles.code)}>{resolved.path}</code>
          </p>
        ) : null}
        {resolved.error ? <Banner status="error" role="alert" title={resolved.error} /> : null}
        {error ? <Banner status="error" role="alert" title={error} /> : null}
      </form>
    </Modal>
  )
}

export function FileDeleteModal({
  node,
  error,
  submitting,
  onConfirm,
  onClose,
}: {
  node: FileTreeNode
  error: string
  submitting: boolean
  onConfirm(): void
  onClose(): void
}) {
  const isDirectory = node.type === 'directory'
  return (
    <Modal
      title={isDirectory ? 'Delete folder?' : 'Delete file?'}
      onClose={() => {
        if (!submitting) onClose()
      }}
      footer={
        <>
          <ApexButton variant="quiet" disabled={submitting} onClick={onClose}>
            Cancel
          </ApexButton>
          <ApexButton variant="danger" disabled={submitting} onClick={onConfirm}>
            {submitting ? 'Deleting…' : 'Delete'}
          </ApexButton>
        </>
      }
    >
      <div {...stylex.props(styles.form)}>
        <p {...stylex.props(styles.meta)}>
          Permanently delete <code {...stylex.props(styles.code)}>{node.path}</code>
          {isDirectory ? ' and all of its contents' : ''}? This cannot be undone.
        </p>
        {error ? <Banner status="error" role="alert" title={error} /> : null}
      </div>
    </Modal>
  )
}
