import Papa from "papaparse";
import { describe, expect, it } from "vitest";
import {
  fileProductSchema,
  readPrice,
  readProductFile,
  TEMPLATE_CSV,
} from "./productImport";

const read = (csv: string, chosen?: any) => {
  const { data, meta } = Papa.parse<Record<string, string>>(csv, {
    header: true,
    skipEmptyLines: "greedy",
  });
  return readProductFile(meta.fields || [], data, chosen);
};

describe("prices", () => {
  it.each([
    ["32", 3200],
    ["$1,234.50", 123450],
    ["A$5.5", 550],
    ["0", 0],
    ["NZD 7.00", 700],
  ])("reads %s", (text, cents) => expect(readPrice(text)).toBe(cents));
  it.each(["", "free", "12,50", "-3", "US$5", "10-20", "€5"])(
    "does not guess at %s",
    text => expect(readPrice(text)).toBeNull()
  );
});

it("reads our own template, with its rows as options of one product", () => {
  const { format, products, problems } = read(TEMPLATE_CSV);
  expect(format).toBe("simple");
  expect(problems).toEqual([]);
  expect(products).toMatchObject([
    {
      title: "Example cartridges",
      shippingCents: 950,
      options: [
        { name: "Size 3", priceCents: 3200, stock: 20 },
        { name: "Size 5", priceCents: 3400, stock: 12 },
      ],
    },
  ]);
  expect(fileProductSchema.safeParse(products[0]).success).toBe(true);
});

it("reads a Shopify export: options, photo rows, and stock Shopify does not count", () => {
  const { format, products, problems } = read(
    [
      "Handle,Title,Body (HTML),Type,Option1 Value,Variant SKU,Variant Inventory Tracker,Variant Inventory Qty,Variant Price,Image Src,Gift Card",
      "ink,Ink,<p>Dark &amp; bold</p>,Ink,Black,'A1,shopify,-2,20.00,http://cdn.example.com/a.jpg,false",
      "ink,,,,Red,A2,,0,21.00,https://cdn.example.com/b.jpg,",
      "ink,,,,,,,,,https://cdn.example.com/c.jpg,",
      "card,Gift card,,,$10,,,,10.00,,true",
      "bad,Bad price,,,Default Title,,shopify,1,oops,,false",
    ].join("\n")
  );
  expect(format).toBe("shopify");
  expect(products).toMatchObject([
    {
      key: "ink",
      description: "Dark & bold",
      imageUrl: "https://cdn.example.com/a.jpg",
      options: [
        { name: "Black", stock: 0, sku: "A1" },
        { name: "Red", stock: null },
      ],
    },
  ]);
  expect(problems.map(p => [p.row, p.title])).toEqual([
    [5, "Gift card"],
    [6, "Bad price"],
  ]);
});

it("reads a WooCommerce export, with options before or after their product", () => {
  const { format, products, problems } = read(
    [
      "ID,Type,SKU,Name,In stock?,Stock,Regular price,Categories,Images,Parent,Attribute 1 value(s)",
      "11,variation,G-M,Gloves - M,1,5,12.00,,,id:10,M",
      '10,variable,G,Gloves,1,,,"Safety, Gloves","https://x.example.com/1.jpg, https://x.example.com/2.jpg",,"M, L"',
      "12,variation,G-L,Gloves - L,0,,13.00,,,G,L",
      "13,simple,S,Soap,1,,4.50,,,,",
      "14,grouped,B,Bundle,1,,,,,,",
      "15,variation,Z,Lost,1,1,1.00,,,id:99,Z",
    ].join("\n")
  );
  expect(format).toBe("woocommerce");
  expect(products).toMatchObject([
    {
      title: "Gloves",
      category: "Safety",
      imageUrl: "https://x.example.com/1.jpg",
      options: [
        { name: "M", stock: 5, priceCents: 1200 },
        { name: "L", stock: 0 },
      ],
    },
    { title: "Soap", options: [{ stock: null, priceCents: 450 }] },
  ]);
  expect(problems.map(p => p.title)).toEqual(["Bundle", "Z"]);
});

it("asks for the columns it cannot find, then uses the supplier's choice", () => {
  const csv = "Thing,RRP\nInk,20\n,5";
  expect(read(csv)).toMatchObject({
    missing: ["title", "price"],
    products: [],
  });
  expect(read(csv, { title: "Thing", price: "RRP" })).toMatchObject({
    missing: [],
    products: [{ title: "Ink", options: [{ priceCents: 2000, stock: null }] }],
    problems: [{ row: 3, reason: "It has no product name." }],
  });
});

it("leaves out a whole product when one of its options is unclear", () => {
  const { products, problems } = read(
    "Product name,Option,Price,Stock\nInk,Red,20,lots\nInk,Blue,20,1\nSoap,,5,1\nSoap,,6,1"
  );
  expect(products).toEqual([]);
  expect(problems.map(p => p.reason)).toEqual([
    "Row 2: the stock is not a whole number.",
    "Row 5 repeats the option “Default”.",
  ]);
});
