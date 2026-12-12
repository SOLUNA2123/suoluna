export type Tally = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  requests: number
}

export type LastRequest = Tally & { model: string }

export type Context = {
  tokens: number
  window: number
  percent: number
  usd: number | null
}

declare module 'claude-code' {
  interface PluginState {
    'token-meter': {
      session: Shaped<Tally>
      turn: Shaped<Tally>
      last: Shaped<LastRequest | null>
      history: Shaped<number[]>
      live: number
      context: Shaped<Context | null>
      isBandHidden: boolean
    }
  }
}
