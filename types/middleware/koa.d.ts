export = HireFireMiddlewareKoa
declare function HireFireMiddlewareKoa(
  ctx: any,
  next: () => Promise<any>,
): Promise<void>
