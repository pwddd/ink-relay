type Meter = {
  requests: number
  sent: number
  received: number
  reused: number
  skipped: number
}
export class Round {
  started = Date.now()
  phase = '发现文件'
  private since = this.started
  phases: Record<string, number> = {}
  total = 0
  done = 0
  retries = 0
  probes = 0
  lan = 0
  failure = ''
  classify(error: unknown) {
    const text = String(error)
    this.failure = /超时|ETIMEDOUT/i.test(text)
      ? '连接超时'
      : /HTTP (\d{3})/.exec(text)?.[0] ||
        (/索引|校验|密钥/.test(text)
          ? '版本或密钥校验'
          : /锁|提交/.test(text)
            ? '提交保护'
            : '连接或本机读写')
  }
  operations: Record<string, number> = {}
  actions: Record<string, number> = {}
  private initial: Meter
  constructor(private meter: Meter) {
    this.initial = { ...meter }
  }
  step(next: string) {
    const now = Date.now()
    this.phases[this.phase] = (this.phases[this.phase] || 0) + now - this.since
    this.phase = next
    this.since = now
  }
  finish(result: string, issues: number, deferred: number) {
    this.step('结束')
    const delta = (k: keyof Meter) => this.meter[k] - this.initial[k]
    return {
      failure: this.failure,
      time: this.started,
      result,
      issues,
      deferred,
      ms: this.since - this.started,
      phases: { ...this.phases },
      operations: { ...this.operations },
      actions: { ...this.actions },
      checked: this.done,
      total: this.total,
      retries: this.retries,
      probes: this.probes,
      lan: this.lan,
      requests: delta('requests'),
      sent: delta('sent'),
      received: delta('received'),
      reused: delta('reused'),
      skipped: delta('skipped'),
    }
  }
}
export type Summary = ReturnType<Round['finish']>
