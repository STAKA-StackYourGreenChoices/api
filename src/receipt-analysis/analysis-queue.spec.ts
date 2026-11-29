import { AnalysisQueue } from './analysis-queue';

describe('AnalysisQueue', () => {
  it('runs jobs one at a time, in order, and survives failures', async () => {
    const queue = new AnalysisQueue();
    const log: string[] = [];
    queue.push('a', async () => {
      await new Promise((r) => setTimeout(r, 5));
      log.push('a');
    });
    queue.push('b', () => Promise.reject(new Error('boom')));
    queue.push('c', () => {
      log.push('c');
      return Promise.resolve();
    });
    expect(log).toEqual([]);
    await queue.drain();
    expect(log).toEqual(['a', 'c']);
    expect(queue.size).toBe(0);
  });
});
