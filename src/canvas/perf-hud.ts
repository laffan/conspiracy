// Stand-in for Hush's perf HUD. The ported ink code reports spans to it;
// here they are no-ops.
class PerfTracer {
  begin(_name: string): void {}
  end(_name: string): void {}
  count(_name: string): void {}
  asyncSpan(_name: string, _ms: number): void {}
}

export const perf = new PerfTracer();
