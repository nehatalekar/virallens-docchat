declare global {
  namespace Express {
    interface Request {
      /** Set by `requireUser`. Read it through `userIdOf(req)`. */
      userId?: string;
    }
  }
}

export {};
