export type Waiting = number

declare module 'claude-code' {
  interface PluginState {
    'quiet-agents': { waiting: Waiting }
  }
}
