import { alignWaylandGpu } from "./waylandGpu.ts";

alignWaylandGpu(process);

require("./compileCache.cjs");
require("./main.cjs");
