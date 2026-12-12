import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, TurnUsage } from 'claude-code'

import type { Context, LastRequest, Tally } from '../types'

const PANE = 'token-meter'
const TITLE = '토큰 미터'
const EMPTY: Tally = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0 }
const HISTORY = 40
// 응답이 스트리밍되는 동안의 대략적 추정: 약 4글자당 1토큰.
const CHARS_PER_TOKEN = 4

const session = atom({ plugin: 'token-meter', key: 'session' } as const, EMPTY, { shape: 'tally-1' })
const turn = atom({ plugin: 'token-meter', key: 'turn' } as const, EMPTY, { shape: 'tally-1' })
const last = atom({ plugin: 'token-meter', key: 'last' } as const, null, { shape: 'last-1' })
const history = atom({ plugin: 'token-meter', key: 'history' } as const, [], { shape: 'history-1' })
const live = atom({ plugin: 'token-meter', key: 'live' } as const, 0)
const context = atom({ plugin: 'token-meter', key: 'context' } as const, null, { shape: 'context-1' })
const isBandHidden = atom({ plugin: 'token-meter', key: 'isBandHidden' } as const, false)

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

function inputOf(t: Tally): number {
  return t.input + t.cacheRead + t.cacheWrite
}

function add(t: Tally, u: TurnUsage): Tally {
  return {
    input: t.input + u.input_tokens,
    output: t.output + u.output_tokens,
    cacheRead: t.cacheRead + u.cache_read_input_tokens,
    cacheWrite: t.cacheWrite + u.cache_creation_input_tokens,
    requests: t.requests + 1,
  }
}

const BARS = '▁▂▃▄▅▆▇█'

function sparkline(values: readonly number[]): string {
  const max = Math.max(1, ...values)

  return values
    .map(v => BARS[Math.min(BARS.length - 1, Math.floor((v / max) * (BARS.length - 1)))] ?? ' ')
    .join('')
}

function cacheHit(t: Tally): number {
  const all = inputOf(t)

  return all === 0 ? 0 : Math.round((t.cacheRead / all) * 100)
}

async function refreshContext($: EngineInterface): Promise<Context | null> {
  const usage = await $.session.usage()
  const tokens = usage.context.tokens ?? 0
  const next: Context = {
    tokens,
    window: usage.context.window,
    percent: usage.context.percent ?? 0,
    usd: usage.cost?.usd ?? null,
  }
  await update($, context, () => next)

  return next
}

async function refreshStatus($: EngineInterface): Promise<void> {
  const s = await read($, session)
  const c = await read($, context)
  const parts = [`토큰 입력 ${fmt(inputOf(s))} / 출력 ${fmt(s.output)}`]
  if (c) parts.push(`컨텍스트 ${c.percent}%`)
  if (c?.usd != null) parts.push(`약 $${c.usd.toFixed(2)}`)
  $.ui.status(parts.join(' · '))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'tokens',
      description: '토큰 미터: 패널 열기, "reset"은 집계 초기화, "band"는 프롬프트 위 줄 숨기기/보이기',
      argumentHint: '[reset|band]',
    })
    void $.ui.open({ id: PANE, title: TITLE })
    await refreshStatus($)

    return next(e)
  })

  on('command.run', { command: 'tokens' }, async ($, e) => {
    const arg = (e.args ?? '').trim()

    if (arg === 'reset') {
      await update($, session, () => EMPTY)
      await update($, turn, () => EMPTY)
      await update($, last, () => null)
      await update($, history, () => [])
      await refreshStatus($)

      return { text: '토큰 집계를 초기화했어요.' }
    }

    if (arg === 'band') {
      const hidden = await update($, isBandHidden, v => !v)

      return { text: hidden ? '프롬프트 위 토큰 줄을 숨겼어요.' : '프롬프트 위 토큰 줄을 다시 보여요.' }
    }

    await $.ui.open({ id: PANE, title: TITLE })

    return { text: '토큰 미터 패널을 열었어요.' }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      await update($, turn, () => EMPTY)
    }

    return next(e)
  })

  // 메인 대화와 서브에이전트의 모든 모델 요청이 여기를 거쳐 스트리밍된다.
  on('turn.step', async function* ($, e, next) {
    let chars = 0
    let shown = 0
    await update($, live, () => 0)

    const stream = next(e)
    for await (const chunk of stream) {
      if (chunk.kind === 'text' || chunk.kind === 'thinking') chars += chunk.text.length
      else if (chunk.kind === 'input') chars += chunk.json.length

      if (chars - shown >= 400) {
        shown = chars
        const estimate = Math.round(chars / CHARS_PER_TOKEN)
        await update($, live, () => estimate)
      }
      yield chunk
    }

    const result = await stream.result
    await update($, live, () => 0)

    const usage = result.usage
    if (usage) {
      await update($, session, t => add(t, usage))
      if (e.agentId === undefined) await update($, turn, t => add(t, usage))
      await update($, last, () => ({ ...add(EMPTY, usage), model: usage.model }))
      const size = usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens + usage.output_tokens
      await update($, history, list => [...list, size].slice(-HISTORY))
      await refreshContext($)
      await refreshStatus($)
    }

    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Progress, Button } = $.ui.resolve(e)
    const s = await read($, session)
    const t = await read($, turn)
    const l = await read($, last)
    const hist = await read($, history)
    const streaming = await read($, live)
    const c = await read($, context)
    const width = Math.max(10, (e.viewport?.columns ?? 40) - 4)

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text bold>세션 누적</Text>
          <Text>
            입력 {fmt(inputOf(s))}  <Text dimColor>(새 입력 {fmt(s.input)} · 캐시 읽기 {fmt(s.cacheRead)} · 캐시 쓰기 {fmt(s.cacheWrite)})</Text>
          </Text>
          <Text>출력 {fmt(s.output)}</Text>
          <Text dimColor>
            요청 {s.requests}회 · 캐시 적중 {cacheHit(s)}%
            {c?.usd != null ? ` · 약 $${c.usd.toFixed(2)} (추정)` : ''}
          </Text>
        </Box>

        {c && (
          <Progress
            label="컨텍스트 창"
            value={c.tokens}
            max={c.window}
            valueText={`${fmt(c.tokens)} / ${fmt(c.window)} (${c.percent}%)`}
            color={c.percent >= 85 ? 'error' : c.percent >= 60 ? 'warning' : 'success'}
          />
        )}

        <Box flexDirection="column">
          <Text bold>이번 턴</Text>
          <Text>
            입력 {fmt(inputOf(t))} · 출력 {fmt(t.output)} · 요청 {t.requests}회
          </Text>
          {streaming > 0 && <Text color="warning">생성 중… 약 {fmt(streaming)} 토큰</Text>}
        </Box>

        {l && (
          <Box flexDirection="column">
            <Text bold>마지막 요청</Text>
            <Text>
              입력 {fmt(inputOf(l))} · 출력 {fmt(l.output)} <Text dimColor>({l.model})</Text>
            </Text>
          </Box>
        )}

        {hist.length > 0 && (
          <Box flexDirection="column">
            <Text bold>요청별 크기 (최근 {Math.min(hist.length, width)}개)</Text>
            <Text color="suggestion">{sparkline(hist.slice(-width))}</Text>
          </Box>
        )}

        <Box gap={1}>
          <Button
            key="reset"
            label="초기화"
            onPress={async () => {
              await update($, session, () => EMPTY)
              await update($, turn, () => EMPTY)
              await update($, last, () => null)
              await update($, history, () => [])
            }}
          />
          <Button key="band" label="프롬프트 줄 켜기/끄기" onPress={() => update($, isBandHidden, v => !v)} />
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (await read($, isBandHidden)) return next(e)

    const s = await read($, session)
    if (s.requests === 0) return next(e)

    const t = await read($, turn)
    const c = await read($, context)
    const streaming = await read($, live)
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box>
        <Text dimColor>
          ◆ 토큰 입력 {fmt(inputOf(s))} · 출력 {fmt(s.output)}
          {' · '}이번 턴 {fmt(inputOf(t) + t.output)}
          {c ? ` · 컨텍스트 ${c.percent}%` : ''}
          {c?.usd != null ? ` · 약 $${c.usd.toFixed(2)}` : ''}
        </Text>
        {streaming > 0 && <Text color="warning"> · ▸ ~{fmt(streaming)}</Text>}
      </Box>
    )
  })
}
