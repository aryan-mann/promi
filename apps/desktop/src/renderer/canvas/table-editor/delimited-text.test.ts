import { describe, expect, it } from "vitest";

import {
  parseDelimited,
  serializeDelimited,
  serializeField,
  type TableRow,
} from "./delimited-text.js";
import { delimitedKind, type DelimitedKind } from "./table-files.js";

function roundTrip(text: string, kind: DelimitedKind = "csv"): string {
  const table = parseDelimited(text, kind);
  return serializeDelimited(table.format, table.rows);
}

function values(text: string, kind: DelimitedKind = "csv"): string[][] {
  return parseDelimited(text, kind).rows.map((row) => [...row.cells]);
}

function edit(rows: readonly TableRow[], row: number, column: number, value: string): TableRow[] {
  return rows.map((current, index) => {
    if (index !== row) return current;
    const cells = [...current.cells];
    while (cells.length <= column) cells.push("");
    cells[column] = value;
    return { ...current, cells };
  });
}

describe("delimited text round trips", () => {
  const unchanged: ReadonlyArray<[string, string, DelimitedKind?]> = [
    ["empty file", ""],
    ["one line ending", "\n"],
    ["simple with trailing newline", "a,b\n1,2\n"],
    ["simple without trailing newline", "a,b\n1,2"],
    ["several trailing blank lines", "a,b\n1,2\n\n\n"],
    ["CRLF", "a,b\r\n1,2\r\n"],
    ["CR only", "a,b\r1,2\r"],
    ["BOM", "\uFEFFname,qty\r\nApple,3\r\n"],
    ["BOM only", "\uFEFF"],
    ["needless quotes kept", "\"a\",b,\"c\"\n\"1\",2,\"3\"\n"],
    ["quote everything", "\"a\",\"b\"\n\"1\",\"2\"\n"],
    ["escaped quotes", "\"say \"\"hi\"\"\",x\n"],
    ["multi-line cells", "id,notes\n1,\"line one\nline two\"\n2,\"crlf\r\ninside\"\n"],
    ["ragged rows", "a,b,c\n1\n1,2,3,4\n\n5,6\n"],
    ["semicolons", "a;b;c\n1,5;2;3\n"],
    ["pipes", "a|b\n1|2\n"],
    ["spaces kept", " a , b \n 1 ,2\n"],
    ["unbalanced quote", "a,\"b\nc,d\n"],
    ["stray quote mid-field", "a,b\"c,d\n"],
    ["single column", "one\ntwo\nthree\n"],
    ["mixed line endings", "a,b\r\n1,2\n3,4\r\n"],
    ["tsv", "a\tb\n\"x\ty\"\t2\n", "tsv"],
    ["tsv with commas", "a,b\tc\n1,2\t3\n", "tsv"],
    ["unicode", "名前,値\n🍎,\"√2\"\n"],
  ];

  it.each(unchanged)("keeps %s byte for byte", (_name, text, kind) => {
    expect(roundTrip(text, kind)).toBe(text);
  });

  it("keeps random delimited text byte for byte", () => {
    const pieces = ["a", "b", "1", " ", ",", ";", "\t", "\"", "\"\"", "\n", "\r\n", "\r", "é"];
    let seed = 7;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    for (let sample = 0; sample < 500; sample += 1) {
      const length = Math.floor(random() * 30);
      const text = Array.from({ length }, () => pieces[Math.floor(random() * pieces.length)]).join("");
      expect(roundTrip(text)).toBe(text);
      expect(roundTrip(text, "tsv")).toBe(text);
    }
  });
});

describe("delimited text parsing", () => {
  it("reads quotes, multi-line cells and ragged rows", () => {
    expect(values("a,\"b,c\",\"d \"\"e\"\"\"\n1,\"x\ny\"\n\n4,5,6,7\n")).toEqual([
      ["a", "b,c", "d \"e\""],
      ["1", "x\ny"],
      [""],
      ["4", "5", "6", "7"],
    ]);
  });

  it("detects the delimiter of a .csv file", () => {
    expect(parseDelimited("a;b\n1;2\n").format.delimiter).toBe(";");
    expect(parseDelimited("a\tb\n1\t2\n").format.delimiter).toBe("\t");
    expect(parseDelimited("a|b|c\n1|2|3\n").format.delimiter).toBe("|");
    expect(parseDelimited("only\none\n").format.delimiter).toBe(",");
    expect(parseDelimited("a,b;c\n1,2;3\n").format.delimiter).toBe(",");
  });

  it("always reads .tsv files as tab separated", () => {
    expect(values("a,b\tc\n", "tsv")).toEqual([["a,b", "c"]]);
  });

  it("records BOM, line endings, the final newline and quoting style", () => {
    expect(parseDelimited("\uFEFF\"a\",\"b\"\r\n\"1\",\"2\"").format).toEqual({
      delimiter: ",",
      bom: true,
      lineEnding: "\r\n",
      finalLineEnding: "",
      quoteAll: true,
    });
    expect(parseDelimited("a,b\n").format).toMatchObject({ lineEnding: "\n", finalLineEnding: "\n", quoteAll: false });
  });

  it("treats an empty file as no rows", () => {
    expect(parseDelimited("").rows).toEqual([]);
    expect(parseDelimited("\uFEFF").rows).toEqual([]);
  });

  it("counts rows with unbalanced quotes", () => {
    expect(parseDelimited("a,\"b\nc\n").malformedRows).toBe(1);
    expect(parseDelimited("a,b\n").malformedRows).toBe(0);
  });

  it("recognises table files by extension", () => {
    expect(delimitedKind("/w/data.CSV")).toBe("csv");
    expect(delimitedKind("/w/data.tsv")).toBe("tsv");
    expect(delimitedKind("/w/data.csv.md")).toBeUndefined();
  });
});

describe("delimited text serialization", () => {
  it("rewrites only the edited field and keeps the rest of the row as written", () => {
    const table = parseDelimited("\"a\",b,\"c\"\n\"1\",2,\"3\"\nx,y,z\n");
    const rows = edit(table.rows, 1, 1, "two, too");
    expect(serializeDelimited(table.format, rows)).toBe("\"a\",b,\"c\"\n\"1\",\"two, too\",\"3\"\nx,y,z\n");
  });

  it("quotes new values the way the file does", () => {
    const quoted = parseDelimited("\"a\",\"b\"\n");
    expect(serializeDelimited(quoted.format, edit(quoted.rows, 0, 1, "plain"))).toBe("\"a\",\"plain\"\n");
    const minimal = parseDelimited("a,b\n");
    expect(serializeDelimited(minimal.format, edit(minimal.rows, 0, 1, "plain"))).toBe("a,plain\n");
  });

  it("quotes values that contain the delimiter, quotes or line breaks", () => {
    const format = { delimiter: ",", quoteAll: false };
    expect(serializeField("a,b", format)).toBe("\"a,b\"");
    expect(serializeField("say \"hi\"", format)).toBe("\"say \"\"hi\"\"\"");
    expect(serializeField("one\ntwo", format)).toBe("\"one\ntwo\"");
    expect(serializeField("cr\r", format)).toBe("\"cr\r\"");
    expect(serializeField("a,b", { delimiter: "\t", quoteAll: false })).toBe("a,b");
    expect(serializeField("a\tb", { delimiter: "\t", quoteAll: false })).toBe("\"a\tb\"");
  });

  it("keeps CRLF and the missing final newline when rows are added and moved", () => {
    const table = parseDelimited("a,b\r\n1,2");
    const [header, last] = table.rows;
    if (!header || !last) throw new Error("expected two rows");
    const added: TableRow = { id: -1, cells: ["3", "4"] };
    expect(serializeDelimited(table.format, [header, last, added])).toBe("a,b\r\n1,2\r\n3,4");
    expect(serializeDelimited(table.format, [last, header])).toBe("1,2\r\na,b");
  });

  it("keeps the BOM and trailing newline after edits", () => {
    const table = parseDelimited("\uFEFFa,b\n1,2\n");
    expect(serializeDelimited(table.format, edit(table.rows, 1, 0, "9"))).toBe("\uFEFFa,b\n9,2\n");
  });

  it("writes a fixed-up row once an unbalanced row is edited", () => {
    const table = parseDelimited("a,\"b\nc\n");
    expect(serializeDelimited(table.format, edit(table.rows, 0, 0, "z"))).toBe("z,\"b\nc\n\"\n");
  });

  it("extends a short row only as far as the edited cell", () => {
    const table = parseDelimited("a,b,c\n1\n");
    expect(serializeDelimited(table.format, edit(table.rows, 1, 2, "3"))).toBe("a,b,c\n1,,3\n");
  });

  it("writes the edited text back the same way it reads", () => {
    const table = parseDelimited("a,b\n");
    const tricky = ["", " ", "\"", "\"\"", ",", "\n", "\r\n", "x\"y", "é,\t"];
    for (const value of tricky) {
      const text = serializeDelimited(table.format, edit(table.rows, 0, 1, value));
      expect(values(text)[0]).toEqual(["a", value]);
    }
  });
});
