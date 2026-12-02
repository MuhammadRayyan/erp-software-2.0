/** What the top-bar setup button shows (GET /api/businesses/[businessId]/setup-status). */
export type SetupStatus =
  | { show: false }
  | {
      show: true;
      doneCount: number;
      requiredCount: number;
      steps: { key: string; title: string; description: string; path: string; done: boolean; optional?: boolean }[];
    };
