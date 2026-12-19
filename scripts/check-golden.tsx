import { createParser } from "@openuidev/react-lang";
import { library } from "../src/library";
import { GOLDEN, TOUR_GOLDEN } from "../src/golden";
const text = process.argv[2] ? require("fs").readFileSync(process.argv[2], "utf8") : process.env.TOUR ? TOUR_GOLDEN : GOLDEN;
const r = createParser(library.toJSONSchema(), library.root).parse(text);
console.log(JSON.stringify({ incomplete: r.meta.incomplete, errors: r.meta.errors, unresolved: r.meta.unresolved, orphaned: r.meta.orphaned, root: r.root ? (r.root as any).typeName ?? "ok" : null }, null, 1));
