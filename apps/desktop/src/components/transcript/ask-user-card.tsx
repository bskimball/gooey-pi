import * as stylex from '@stylexjs/stylex'
import { styles } from 'apex-ui/styles/ask-user.stylex'
import { styles as questionStyles } from 'apex-ui/styles/overlays.stylex'
import { FOCUS_EXTENSION_UI_EVENT, SKIPPED_ANSWER } from 'apex-ui/ExtensionUiModal'
import { motion } from 'motion/react'
import { memo } from 'react'
import type { MessagePart } from '@/types/api'
import { boundText } from '@/lib/render-bounds'
import { ChatCircleDots, Check, PencilSimple, WarningCircle } from '../icons'
import { arrivalMotionProps, useInstantMotion } from '../ContentMotion'

type ToolCall = Extract<MessagePart, { type: 'toolCall' }>
type ToolResult = Extract<MessagePart, { type: 'toolResult' }>

export interface AskUserItem {
  question: string
  options?: string[]
  answer?: string
  freeform?: boolean
  context?: string
}

export interface AskUserExchange {
  state: 'waiting' | 'answered' | 'dismissed' | 'failed'
  items: AskUserItem[]
  /** Result text shown when the answers could not be matched to the questions. */
  response?: string
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined)

function parseRecord(value: unknown): Record<string, unknown> | undefined {
  if (isRecord(value)) return value
  if (typeof value !== 'string') return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function questionsFrom(args: unknown): AskUserItem[] | undefined {
  const questions = parseRecord(args)?.questions
  if (!Array.isArray(questions) || !questions.length) return undefined
  const items: AskUserItem[] = []
  for (const item of questions) {
    if (!isRecord(item)) return undefined
    const question = text(item.question)
    if (!question) return undefined
    const options = Array.isArray(item.options) ? item.options.map(text).filter((option) => option !== undefined) : []
    items.push(options.length ? { question, options } : { question })
  }
  return items
}

function answersFromDetails(details: unknown): Array<Omit<AskUserItem, 'question'>> | undefined {
  const answers = parseRecord(details)?.answers
  if (!Array.isArray(answers) || !answers.length) return undefined
  return answers.map((entry) => (isRecord(entry) ? { answer: text(entry.answer), freeform: entry.answerSource === 'freeform', context: text(entry.context) } : {}))
}

/** Pi's ask_user result text: "1. The user selected: X\nAdditional context: Y", one block per question. */
const ANSWER_BLOCK = /^(\d+)\. The user (selected|answered): ([\s\S]*?)(?:\nAdditional context: ([\s\S]*))?$/

function answersFromText(resultText: string, count: number): Array<Omit<AskUserItem, 'question'>> | undefined {
  const answers: Array<Omit<AskUserItem, 'question'>> = Array.from({ length: count }, () => ({}))
  let matched = 0
  for (const block of resultText.trim().split(/\n\n(?=\d+\. The user )/)) {
    const match = ANSWER_BLOCK.exec(block.trim())
    const index = match ? Number(match[1]) - 1 : -1
    if (!match || index < 0 || index >= count) continue
    answers[index] = { answer: text(match[3]), freeform: match[2] === 'answered', context: text(match[4]) }
    matched += 1
  }
  return matched ? answers : undefined
}

/** Reads an ask-style tool call and its result as questions and answers; undefined when the call carries no questions. */
export function askUserExchange(call: ToolCall, result?: ToolResult): AskUserExchange | undefined {
  const items = questionsFrom(call.args)
  if (!items) return undefined
  if (!result || result.streaming) return { state: 'waiting', items }
  if (result.isError) return { state: 'failed', items, response: text(result.text) }
  const answers = answersFromDetails(result.details) ?? answersFromText(result.text, items.length)
  if (answers?.some((entry) => entry.answer)) return { state: 'answered', items: items.map((item, index) => ({ ...item, ...answers[index] })) }
  if (parseRecord(result.details)?.cancelled === true) return { state: 'dismissed', items }
  return { state: 'answered', items, response: text(result.text) }
}

const TITLES: Record<AskUserExchange['state'], (count: number) => string> = {
  waiting: (count) => (count === 1 ? 'Waiting for your answer' : `Waiting for your answers to ${count} questions`),
  answered: (count) => (count === 1 ? 'You answered a question' : `You answered ${count} questions`),
  dismissed: (count) => (count === 1 ? 'Question dismissed' : `${count} questions dismissed`),
  failed: () => 'Question failed',
}

export const AskUserCard = memo(function AskUserCard({ exchange, animateArrival = false }: { exchange: AskUserExchange; animateArrival?: boolean }) {
  const instant = useInstantMotion()
  const { state, items, response } = exchange
  const title = TITLES[state](items.length)
  const Icon = state === 'failed' ? WarningCircle : state === 'answered' ? Check : ChatCircleDots
  return (
    <motion.section
      className={`ask-user-card is-${state} ${stylex.props(styles.exchange).className ?? ''}`}
      aria-label={title}
      {...arrivalMotionProps(instant, animateArrival)}
    >
      <header {...stylex.props(styles.header)}>
        <Icon
          size={15}
          aria-hidden="true"
          {...stylex.props(styles.icon, state === 'waiting' && styles.waiting, state === 'answered' && styles.answered, state === 'failed' && styles.failed)}
        />
        {title}
        {state === 'waiting' && (
          <button type="button" {...stylex.props(styles.jump)} onClick={() => window.dispatchEvent(new CustomEvent(FOCUS_EXTENSION_UI_EVENT))}>
            Answer below
          </button>
        )}
      </header>
      <div {...stylex.props(styles.body)}>
        <ol {...stylex.props(styles.list, items.length > 1 && styles.numbered)}>
          {items.map((item, index) => (
            <li key={index} {...stylex.props(styles.item)}>
              <p {...stylex.props(styles.question, state === 'answered' && styles.answeredQuestion)}>{item.question}</p>
              {state === 'waiting' && item.options?.length ? (
                <div {...stylex.props(styles.preview)}>
                  {item.options.map((option, i) => (
                    <div key={i} {...stylex.props(styles.previewRow)}>
                      <span aria-hidden="true" {...stylex.props(questionStyles.extensionQuestionOptionIndex)}>{i + 1}</span>
                      <span>{option}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              {item.answer ? (
                <p {...stylex.props(styles.answer, item.freeform && item.answer === SKIPPED_ANSWER && questionStyles.skippedBadge)}>
                  {item.freeform && item.answer !== SKIPPED_ANSWER && <PencilSimple size={12} role="img" aria-label="Written answer" {...stylex.props(styles.answerIcon)} />}
                  {boundText(item.answer, 2_000, '…')}
                </p>
              ) : state === 'answered' && !response ? (
                <p {...stylex.props(styles.note)}>No answer</p>
              ) : null}
              {item.context && <p {...stylex.props(styles.note)}>{boundText(item.context, 2_000, '…')}</p>}
            </li>
          ))}
        </ol>
        {response && <p {...stylex.props(styles.response, state === 'failed' && styles.failed)}>{boundText(response, 2_000, '…')}</p>}
      </div>
    </motion.section>
  )
})
