export type LiveRecognition = {
  cues: { start: number; end: number; text: string }[];
  processingSeconds: number;
  windowStart: number;
  windowEnd: number;
  busy?: boolean;
};

export async function createLiveSync(_path: string) {
  return {
    duration: async (): Promise<number | undefined> => undefined,
    recognize: async (_time: number, _options?: { duration?: number; lookBehind?: number }): Promise<LiveRecognition> =>
      ({ cues: [], processingSeconds: 0, windowStart: 0, windowEnd: 0 }),
    close() {},
  };
}
