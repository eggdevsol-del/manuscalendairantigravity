/**
 * A supplier's product file, read in the browser and checked again on the server. It understands the files
 * Shopify and WooCommerce export, and Tattoi's own simple template. Nothing is guessed: a row it cannot use
 * comes back as a problem with its row number.
 */
import { z } from "zod";
import { plainLine, plainText } from "./plainText";

export const FILE_MAX_BYTES = 5 * 1024 * 1024;
export const FILE_MAX_ROWS = 5000;
/** Products sent to the server at once. */
export const FILE_BATCH = 100;
export const MAX_OPTIONS = 250;

export const fileProductSchema = z.object({
  /** The same product in a later file. */
  key: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(255),
  description: z.string().max(10000),
  category: z.string().max(255),
  imageUrl: z.string().url().max(2048).startsWith("https://").nullable(),
  /** Per item. Null: the file does not say. */
  shippingCents: z.number().int().min(0).max(10_000_000).nullable(),
  options: z
    .array(
      z.object({
        key: z.string().trim().min(1).max(200),
        name: z.string().trim().min(1).max(255),
        priceCents: z.number().int().positive().max(100_000_000),
        /** Null: the file does not give a number. */
        stock: z.number().int().min(0).max(1_000_000).nullable(),
        sku: z.string().max(100),
      })
    )
    .min(1)
    .max(MAX_OPTIONS),
});
export type FileProduct = z.infer<typeof fileProductSchema>;

export type FileFormat = "shopify" | "woocommerce" | "simple";
export type FileProblem = { row: number; title: string; reason: string };
export type FileColumns = Partial<Record<Column, string>>;
export type FileReading = {
  format: FileFormat;
  columns: FileColumns;
  /** Columns that must be there and are not. Nothing was read. */
  missing: Column[];
  products: FileProduct[];
  problems: FileProblem[];
};

type Row = Record<string, string | undefined>;
export type Column =
  | "title"
  | "option"
  | "price"
  | "stock"
  | "sku"
  | "delivery"
  | "description"
  | "category"
  | "image";

/** What each column is called on screen, in the order the template has them. */
export const COLUMN_LABELS: Record<Column, string> = {
  title: "Product name",
  option: "Option",
  price: "Price",
  stock: "Stock",
  sku: "SKU",
  delivery: "Delivery price",
  description: "Description",
  category: "Category",
  image: "Photo link",
};
export const TEMPLATE_COLUMNS = Object.keys(COLUMN_LABELS) as Column[];
export const TEMPLATE_CSV = [
  TEMPLATE_COLUMNS.map(column => COLUMN_LABELS[column]).join(","),
  "Example cartridges,Size 3,32.00,20,EX-3,9.50,Box of 20,Needles,",
  "Example cartridges,Size 5,34.00,12,EX-5,9.50,Box of 20,Needles,",
].join("\r\n");

const SIMPLE: Record<Column, string[]> = {
  title: ["product name", "product", "title", "name", "item"],
  option: ["option", "variant", "option name", "size", "variation"],
  price: [
    "price",
    "regular price",
    "retail price",
    "unit price",
    "price aud",
    "price nzd",
  ],
  stock: [
    "stock",
    "quantity",
    "qty",
    "inventory",
    "stock quantity",
    "in stock",
  ],
  sku: ["sku", "code", "product code"],
  delivery: ["delivery price", "delivery", "shipping", "shipping price"],
  description: ["description", "details"],
  category: ["category", "type", "categories"],
  image: ["photo link", "photo", "image", "image url", "image link", "picture"],
};

const tidy = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
/** One spelling for a name, so the same product in a later file is recognised. */
export const nameKey = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

/** "$1,234.50" to cents. Null when it is not clearly a price in dollars. */
export function readPrice(text: string | undefined): number | null {
  const value = (text || "").trim().replace(/^(?:A\$|NZ\$|AUD|NZD|\$)\s*/i, "");
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,4})?$/.test(value)) return null;
  const cents = Math.round(Number(value.replace(/,/g, "")) * 100);
  return cents <= 100_000_000 ? cents : null;
}
/** A count, or null when the file gives none. Undefined when it is not a number. */
function readStock(text: string | undefined): number | null | undefined {
  const value = (text || "").trim().replace(/,(?=\d{3}\b)/g, "");
  if (!value) return null;
  if (!/^-?\d+(\.0+)?$/.test(value)) return undefined;
  return Math.min(1_000_000, Math.max(0, Number(value)));
}
function readPhoto(text: string | undefined): string | null {
  try {
    const url = new URL((text || "").split(/,\s*(?=https?:)/)[0].trim());
    if (url.protocol === "http:") url.protocol = "https:";
    return url.protocol === "https:" && url.href.length <= 2048
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** Reads a cell by any of a column's names, whatever its capitals. */
function cells(headers: string[]) {
  const byName = new Map(headers.map(header => [tidy(header), header]));
  return {
    has: (...names: string[]) => names.some(name => byName.has(name)),
    get: (row: Row, ...names: string[]) => {
      for (const name of names) {
        const value = row[byName.get(name) ?? ""]?.trim();
        if (value) return value;
      }
      return "";
    },
  };
}

type Draft = Omit<FileProduct, "options"> & {
  row: number;
  options: FileProduct["options"];
  problem?: string;
};

export function readProductFile(
  headers: string[],
  rows: Row[],
  /** The supplier's own column choices, for a file that is neither export. */
  chosen?: FileColumns
): FileReading {
  const file = cells(headers);
  const format: FileFormat = chosen
    ? "simple"
    : file.has("handle", "url handle") && file.has("variant price", "price")
      ? "shopify"
      : file.has("type") && file.has("regular price") && file.has("name")
        ? "woocommerce"
        : "simple";
  const drafts = new Map<string, Draft>();
  const problems: FileProblem[] = [];
  // Row 1 is the headings, as a spreadsheet shows it.
  const at = (index: number) => index + 2;
  const start = (key: string, row: number, about: Partial<Draft>): Draft => {
    const old = drafts.get(key);
    if (old) return old;
    const draft: Draft = {
      key,
      row,
      title: "",
      description: "",
      category: "",
      imageUrl: null,
      shippingCents: null,
      options: [],
      ...about,
    };
    drafts.set(key, draft);
    return draft;
  };
  const addOption = (
    draft: Draft,
    row: number,
    option: {
      name: string;
      price: string;
      stock: number | null | undefined;
      sku: string;
      key?: string;
    }
  ) => {
    const name = plainLine(option.name) || "Default";
    const key = option.key || nameKey(name).slice(0, 200) || "default";
    const priceCents = readPrice(option.price);
    const problem = !priceCents
      ? option.price
        ? `Row ${row}: “${option.price.slice(0, 30)}” is not a price Tattoi can read.`
        : `Row ${row} has no price.`
      : option.stock === undefined
        ? `Row ${row}: the stock is not a whole number.`
        : draft.options.some(item => item.key === key)
          ? `Row ${row} repeats the option “${name}”.`
          : draft.options.length >= MAX_OPTIONS
            ? `It has more than ${MAX_OPTIONS} options.`
            : undefined;
    if (problem) draft.problem ??= problem;
    else
      draft.options.push({
        key,
        name,
        priceCents: priceCents!,
        stock: option.stock!,
        sku: plainLine(option.sku, 100),
      });
  };

  let columns: FileColumns = {};
  if (format === "shopify") {
    rows.forEach((row, index) => {
      const handle = file.get(row, "handle", "url handle").toLowerCase();
      if (!handle) return;
      const draft = start(handle.slice(0, 200), at(index), {
        title: plainLine(file.get(row, "title")),
        description: plainText(file.get(row, "body (html)", "description")),
        category: plainLine(file.get(row, "type")),
      });
      draft.imageUrl ??= readPhoto(
        file.get(row, "image src", "product image url")
      );
      if (/^true$/i.test(file.get(row, "gift card")))
        draft.problem ??= "Gift cards cannot be sold on Tattoi.";
      const price = file.get(row, "variant price", "price");
      // a row with only a photo belongs to the product above
      if (!price && !file.get(row, "option1 value")) return;
      const tracked =
        !file.has("variant inventory tracker", "inventory tracker") ||
        !!file.get(row, "variant inventory tracker", "inventory tracker");
      const name = ["option1 value", "option2 value", "option3 value"]
        .map(column => file.get(row, column))
        .filter(value => value && value.toLowerCase() !== "default title")
        .join(" / ");
      addOption(draft, at(index), {
        name,
        price,
        stock: tracked
          ? readStock(
              file.get(row, "variant inventory qty", "inventory quantity")
            )
          : null,
        sku: file.get(row, "variant sku", "sku").replace(/^'/, ""),
      });
    });
  } else if (format === "woocommerce") {
    const parents = new Map<string, Draft>();
    const about = (row: Row): Partial<Draft> => ({
      title: plainLine(file.get(row, "name")),
      description: plainText(file.get(row, "short description", "description")),
      category: plainLine(file.get(row, "categories").split(",")[0]),
      imageUrl: readPhoto(file.get(row, "images")),
    });
    const kind = (row: Row) =>
      file
        .get(row, "type")
        .toLowerCase()
        .split(",")
        .map(part => part.trim());
    const keyOf = (row: Row) =>
      file.get(row, "id")
        ? `woo-${file.get(row, "id")}`
        : nameKey(file.get(row, "sku") || file.get(row, "name"));
    const stock = (row: Row) =>
      file.get(row, "in stock?") === "0"
        ? 0
        : readStock(file.get(row, "stock"));
    const price = (row: Row) => file.get(row, "regular price", "sale price");
    rows.forEach((row, index) => {
      if (kind(row).includes("variation")) return;
      const key = keyOf(row).slice(0, 200);
      if (!key) return;
      if (drafts.has(key)) {
        problems.push({
          row: at(index),
          title: plainLine(file.get(row, "name")),
          reason: "It is in the file twice.",
        });
        return;
      }
      const draft = start(key, at(index), about(row));
      const sku = file.get(row, "sku");
      for (const name of [
        file.get(row, "id") && `id:${file.get(row, "id")}`,
        sku,
      ])
        if (name) parents.set(name.toLowerCase(), draft);
      if (kind(row).includes("variable")) return;
      if (!kind(row).includes("simple")) {
        draft.problem = "Tattoi cannot sell this kind of product.";
        return;
      }
      addOption(draft, at(index), {
        name: "",
        price: price(row),
        stock: stock(row),
        sku,
      });
    });
    rows.forEach((row, index) => {
      if (!kind(row).includes("variation")) return;
      const draft = parents.get(file.get(row, "parent").toLowerCase());
      const name =
        [1, 2, 3, 4, 5]
          .map(n => file.get(row, `attribute ${n} value(s)`))
          .filter(Boolean)
          .join(" / ") || file.get(row, "name");
      if (!draft) {
        problems.push({
          row: at(index),
          title: plainLine(name),
          reason: "Its main product is not in the file.",
        });
        return;
      }
      addOption(draft, at(index), {
        name,
        key: file.get(row, "id") ? `woo-${file.get(row, "id")}` : undefined,
        price: price(row),
        stock: stock(row),
        sku: file.get(row, "sku"),
      });
    });
  } else {
    columns =
      chosen ??
      Object.fromEntries(
        TEMPLATE_COLUMNS.flatMap(column => {
          const header =
            headers.find(name => tidy(name) === SIMPLE[column][0]) ??
            headers.find(name => SIMPLE[column].includes(tidy(name)));
          return header ? [[column, header]] : [];
        })
      );
    const missing = (["title", "price"] as const).filter(
      column => !columns[column]
    );
    if (missing.length)
      return { format, columns, missing, products: [], problems: [] };
    const read = (row: Row, column: Column) =>
      (columns[column] ? row[columns[column]!] : "")?.trim() || "";
    rows.forEach((row, index) => {
      const title = plainLine(read(row, "title"));
      if (!title) {
        problems.push({
          row: at(index),
          title: "",
          reason: "It has no product name.",
        });
        return;
      }
      const draft = start(
        nameKey(title).slice(0, 200) || title.slice(0, 200),
        at(index),
        {
          title,
          description: plainText(read(row, "description")),
          category: plainLine(read(row, "category")),
          imageUrl: readPhoto(read(row, "image")),
        }
      );
      const delivery = read(row, "delivery");
      if (delivery && draft.shippingCents === null) {
        draft.shippingCents = readPrice(delivery);
        if (draft.shippingCents === null)
          draft.problem ??= `Row ${at(index)}: “${delivery.slice(0, 30)}” is not a delivery price Tattoi can read.`;
      }
      addOption(draft, at(index), {
        name: read(row, "option"),
        price: read(row, "price"),
        stock: readStock(read(row, "stock")),
        sku: read(row, "sku"),
      });
    });
  }

  const products: FileProduct[] = [];
  for (const { row, problem, ...draft } of drafts.values()) {
    const reason =
      problem ??
      (!draft.title
        ? "It has no product name."
        : !draft.options.length
          ? "It has no price."
          : undefined);
    if (reason) problems.push({ row, title: draft.title || draft.key, reason });
    else products.push(draft);
  }
  problems.sort((a, b) => a.row - b.row);
  return { format, columns, missing: [], products, problems };
}
