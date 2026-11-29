import { api } from "./api";

export const reviewSource = {
  cases: () => api.review.mockCases(),
  start: (caseId: string) => api.review.startAttempt(caseId),
  result: (attemptId: string) => api.review.result(attemptId),
};
