import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'token-meter',
  component: 'Pane',
  requestId: 'token-meter',
  props: {
    title: '토큰 미터',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const USAGE = {
  input_tokens: 1200,
  output_tokens: 800,
  cache_read_input_tokens: 30000,
  cache_creation_input_tokens: 500,
  model: 'test-model',
}

test('모델 요청 하나가 패널과 프롬프트 위 줄에 집계된다', async ($, on) => {
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: 31700, window: 200000, percent: 16 },
      rateLimits: [],
      cost: { usd: 0.12 },
    },
  }))
  on('ui.status', () => ({ value: undefined }))
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'hello world', ref: 1 }
    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'hello world',
      toolUses: [],
      stopReason: 'end_turn',
      usage: USAGE,
    }
  })

  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'test-model', messageCount: 1 })
  for await (const _ of stream) {
    // 끝까지 읽는다
  }

  for (const surface of ['terminal', 'desktop', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^출력/ }))?.text).toBe('출력 800')
    expect((await ui.find({ type: 'Text', text: /요청 1회/ }))?.text).toContain('캐시 적중 95%')
    await ui.unmount()
  }

  const band = await $.ui.mount({
    plugin: 'token-meter',
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 4, bodyColumns: 80, scroll: { offset: 0, bodyRows: 4 }, view: {} },
    surface: 'terminal',
  })
  expect((await band.find({ type: 'Text', text: /토큰 입력/ }))?.text).toContain('32k · 출력 800')
  await band.unmount()
})
