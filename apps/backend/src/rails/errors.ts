/** Quote cannot be produced (unknown asset, below minimum, insufficient depth, closed market...). */
export class QuoteRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuoteRejected";
  }
}

/** Venue refuses the request from this IP's region (Jupiter Prediction blocks KR/US). */
export class RegionBlockedError extends Error {
  constructor(message = "venue unavailable in this region") {
    super(message);
    this.name = "RegionBlockedError";
  }
}

/** Token is not found or not verified — protects against fake xStocks/PreStocks mints. */
export class UnverifiedTokenError extends Error {
  constructor(public readonly mint: string, reason: string) {
    super(`unverified token ${mint}: ${reason}`);
    this.name = "UnverifiedTokenError";
  }
}
