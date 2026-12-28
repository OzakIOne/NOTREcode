/**
 * How a turn's failure reason starts when the process carrying the turn was lost (its CLI, its keeper or its server), not
 * when the turn itself failed: the thread's queue goes on after such a turn once the old process is proven gone.
 */
export const deliveryUncertain = 'delivery uncertain'
