import Papa from "papaparse";
import { useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { money } from "@/features/workspace/bookingPresentation";
import {
  COLUMN_LABELS,
  FILE_BATCH,
  FILE_MAX_BYTES,
  FILE_MAX_ROWS,
  readProductFile,
  TEMPLATE_COLUMNS,
  TEMPLATE_CSV,
  type FileColumns,
  type FileReading,
} from "@shared/productImport";
import { Action, ActionLink, Panel, Row } from "../design/primitives";
import { DetailsSheet } from "./DetailsSheet";

type Table = { headers: string[]; rows: Record<string, string>[] };
type Status = "new" | "update" | "exists";
const FORMATS = {
  shopify: "a Shopify product export",
  woocommerce: "a WooCommerce product export",
  simple: "a simple product list",
};
const count = (n: number) => `${n} ${n === 1 ? "product" : "products"}`;

/** Adding products from a CSV file: read here, checked against what they already have, then saved. */
export function ProductFileImport({ currency }: { currency: string }) {
  const utils = trpc.useUtils();
  const [name, setName] = useState("");
  const [table, setTable] = useState<Table>();
  const [columns, setColumns] = useState<FileColumns>({});
  const [reading, setReading] = useState<FileReading>();
  const [statuses, setStatuses] = useState<Map<string, Status>>();
  const [rights, setRights] = useState(false);
  const [replaceStock, setReplaceStock] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "checking" | "saving">("");
  const [saved, setSaved] = useState<number>();
  const [done, setDone] = useState(0);
  const file = trpc.catalogue.importFile.useMutation();
  /** Only the newest file's answers are shown. */
  const turn = useRef(0);

  const send = async (
    products: FileReading["products"],
    dryRun: boolean,
    onBatch: (statuses: { key: string; status: Status }[]) => void
  ) => {
    for (let at = 0; at < products.length; at += FILE_BATCH)
      onBatch(
        await file.mutateAsync({
          products: products.slice(at, at + FILE_BATCH),
          confirmsRights: true,
          dryRun,
          replaceStock,
        })
      );
  };
  const check = async (next: Table, chosen?: FileColumns) => {
    const mine = ++turn.current;
    setError("");
    setSaved(undefined);
    setStatuses(undefined);
    const result = readProductFile(next.headers, next.rows, chosen);
    setReading(result);
    setColumns(result.columns);
    if (result.missing.length || !result.products.length) return;
    setBusy("checking");
    try {
      const found = new Map<string, Status>();
      await send(result.products, true, batch =>
        batch.forEach(item => found.set(item.key, item.status))
      );
      if (mine === turn.current) setStatuses(found);
    } catch (e) {
      if (mine === turn.current) setError((e as Error).message);
    } finally {
      if (mine === turn.current) setBusy("");
    }
  };
  const read = (picked?: File) => {
    if (!picked) return;
    turn.current++;
    setError("");
    setTable(undefined);
    setReading(undefined);
    setStatuses(undefined);
    setSaved(undefined);
    setBusy("");
    if (picked.size > FILE_MAX_BYTES) {
      setError("Use a CSV file smaller than 5 MB.");
      return;
    }
    setName(picked.name);
    Papa.parse<Record<string, string>>(picked, {
      header: true,
      skipEmptyLines: "greedy",
      complete: ({ data, meta, errors }) => {
        // short rows are normal in exports; broken quotes mean the rest cannot be trusted
        if (errors.some(item => item.type === "Quotes")) {
          setError("That file has broken quotes. Export it again as CSV.");
          return;
        }
        if (data.length > FILE_MAX_ROWS) {
          setError(`Use up to ${FILE_MAX_ROWS} rows at a time.`);
          return;
        }
        const next = { headers: meta.fields || [], rows: data };
        setTable(next);
        void check(next);
      },
      error: () =>
        setError("That file could not be read. Save it as CSV and try again."),
    });
  };
  const usable = (reading?.products || []).filter(
    product => statuses && statuses.get(product.key) !== "exists"
  );
  const updates = usable.filter(p => statuses?.get(p.key) === "update").length;
  const already = (reading?.products || []).filter(
    product => statuses?.get(product.key) === "exists"
  );
  const save = async () => {
    setError("");
    setBusy("saving");
    setDone(0);
    let total = 0;
    try {
      await send(usable, false, batch => {
        total += batch.filter(item => item.status !== "exists").length;
        setDone(total);
      });
      setSaved(total);
    } catch (e) {
      setError(
        `${(e as Error).message}${total ? ` ${count(total)} were saved. You can save the file again; nothing is added twice.` : ""}`
      );
    } finally {
      setBusy("");
      void utils.storefront.getProducts.invalidate();
      void utils.catalogue.needsCount.invalidate();
      void utils.merchantAuth.getDashboardStats.invalidate();
    }
  };

  return (
    <div className="v3-stack">
      <p>
        Use the product export from Shopify or WooCommerce, or our template.
        Prices must be in {currency}.
      </p>
      <form
        className="v3-form"
        onSubmit={e => {
          e.preventDefault();
          if (rights && usable.length && !busy) void save();
        }}
      >
        <fieldset disabled={busy === "saving"}>
          <label>
            CSV file
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={e => {
                read(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <small>Up to {FILE_MAX_ROWS} rows and 5 MB.</small>
          </label>
          <a
            className="v3-action v3-action-quiet"
            href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE_CSV)}`}
            download="tattoi-products.csv"
          >
            Download the template
          </a>
          {reading && (
            <p role="status">
              {name} looks like {FORMATS[reading.format]}.
            </p>
          )}
          {table && reading?.format === "simple" && (
            <DetailsSheet
              title="Match the columns"
              reveal={!!reading.missing.length}
            >
              <div className="v3-form">
                {TEMPLATE_COLUMNS.map(column => (
                  <label key={column}>
                    {COLUMN_LABELS[column]}
                    <select
                      value={columns[column] || ""}
                      onChange={e => {
                        const next = {
                          ...columns,
                          [column]: e.target.value || undefined,
                        };
                        setColumns(next);
                        void check(table, next);
                      }}
                    >
                      <option value="">Not in this file</option>
                      {table.headers.map(header => (
                        <option key={header} value={header}>
                          {header}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </DetailsSheet>
          )}
          {!!reading?.missing.length && (
            <p role="alert">
              Choose which column holds the{" "}
              {reading.missing
                .map(column => COLUMN_LABELS[column].toLowerCase())
                .join(" and the ")}
              .
            </p>
          )}
          {busy === "checking" && <p role="status">Checking your products…</p>}
          {statuses && saved === undefined && (
            <Panel>
              <h3>{count(usable.length)} ready to save</h3>
              <p>
                {usable.length - updates} new and {updates} to update. New
                products start hidden.
              </p>
              {!!usable.length && (
                <DetailsSheet title="See the products">
                  {usable.slice(0, 200).map(product => (
                    <Row
                      key={product.key}
                      title={product.title}
                      detail={`${statuses.get(product.key) === "update" ? "Update" : "New"} · ${money(
                        Math.min(...product.options.map(o => o.priceCents)),
                        currency
                      )} · ${product.options.length === 1 ? "1 option" : `${product.options.length} options`}`}
                    />
                  ))}
                  {usable.length > 200 && (
                    <p>And {usable.length - 200} more.</p>
                  )}
                </DetailsSheet>
              )}
            </Panel>
          )}
          {!!already.length && saved === undefined && (
            <DetailsSheet title={`${count(already.length)} you already have`}>
              <p>
                You already sell a product with the same name, so these are left
                alone.
              </p>
              {already.map(product => (
                <Row key={product.key} title={product.title} />
              ))}
            </DetailsSheet>
          )}
          {!!reading?.problems.length && (
            <DetailsSheet
              title={`${reading.problems.length} could not be read`}
            >
              {reading.problems.map((problem, index) => (
                <Row
                  key={index}
                  title={problem.title || `Row ${problem.row}`}
                  detail={problem.reason}
                />
              ))}
            </DetailsSheet>
          )}
          {statuses && !!usable.length && saved === undefined && (
            <div className="v3-check-list">
              {!!updates && (
                <label>
                  <input
                    type="checkbox"
                    checked={replaceStock}
                    onChange={e => setReplaceStock(e.target.checked)}
                  />
                  Also change my stock counts to the ones in this file.
                </label>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={rights}
                  onChange={e => setRights(e.target.checked)}
                />
                I may use these product names, words and photos on Tattoi.
              </label>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          {statuses && !!usable.length && saved === undefined && (
            <Action type="submit" disabled={!rights || !!busy}>
              {busy === "saving"
                ? `Saving ${done} of ${usable.length}…`
                : `Save ${count(usable.length)}`}
            </Action>
          )}
        </fieldset>
      </form>
      {saved !== undefined && (
        <Panel>
          <h3 role="status">{count(saved)} saved</h3>
          <ActionLink href="/merchant/products" tone="primary">
            Choose what to sell
          </ActionLink>
        </Panel>
      )}
    </div>
  );
}
