import type { MotionMeta } from '../bundle';
export declare function compileMoment({ steps, outputs }: NonNullable<MotionMeta['moment_program']>): (t: number) => Uint32Array<ArrayBuffer>;
