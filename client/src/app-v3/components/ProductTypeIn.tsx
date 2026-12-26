import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Action, ActionLink, Panel } from "../design/primitives";

type Option = { name: string; price: string; stock: string; sku: string };
const emptyOption = (): Option => ({ name: "", price: "", stock: "", sku: "" });
const empty = () => ({
  title: "",
  description: "",
  imageUrl: "",
  delivery: "",
  fulfillmentType: "delivery" as "delivery" | "pickup" | "both" | "digital",
  options: [emptyOption()],
});

/** A product typed in by hand. It is saved hidden, like every other new product. */
export function ProductTypeIn({ currency }: { currency: string }) {
  const utils = trpc.useUtils();
  const [draft, setDraft] = useState(empty);
  const [saved, setSaved] = useState("");
  const [photoError, setPhotoError] = useState("");
  const upload = trpc.upload.uploadImage.useMutation();
  const create = trpc.storefront.createProduct.useMutation({
    onSuccess: (_result, sent) => {
      setSaved(sent.title);
      setDraft(empty());
      void utils.storefront.getProducts.invalidate();
      void utils.merchantAuth.getDashboardStats.invalidate();
    },
  });
  const many = draft.options.length > 1;
  const delivers = ["delivery", "both"].includes(draft.fulfillmentType);
  const change = (next: Partial<ReturnType<typeof empty>>) => {
    setSaved("");
    setDraft(current => ({ ...current, ...next }));
  };
  const changeOption = (index: number, next: Partial<Option>) =>
    change({
      options: draft.options.map((option, i) =>
        i === index ? { ...option, ...next } : option
      ),
    });
  const photo = async (file?: File) => {
    if (!file) return;
    setPhotoError("");
    if (!file.type.startsWith("image/") || file.size > 10 * 1024 * 1024) {
      setPhotoError("Choose an image smaller than 10 MB.");
      return;
    }
    try {
      const fileData = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const { url } = await upload.mutateAsync({
        fileName: file.name,
        fileData,
        contentType: file.type,
      });
      change({ imageUrl: url });
    } catch {
      setPhotoError("Couldn’t upload this photo. Try again.");
    }
  };
  const cents = (value: string) => Math.round(Number(value) * 100);
  return (
    <form
      className="v3-form"
      onSubmit={e => {
        e.preventDefault();
        if (create.isPending || upload.isPending) return;
        const options = draft.options.map(option => ({
          name: option.name.trim(),
          priceCents: cents(option.price),
          inventoryCount: Number(option.stock),
          sku: option.sku.trim() || undefined,
        }));
        create.mutate({
          title: draft.title.trim(),
          description: draft.description.trim(),
          priceCents: Math.min(...options.map(option => option.priceCents)),
          inventoryCount: options[0].inventoryCount,
          shippingCents: delivers && draft.delivery ? cents(draft.delivery) : 0,
          fulfillmentType: draft.fulfillmentType,
          isActive: false,
          ...(draft.imageUrl ? { imageUrl: draft.imageUrl } : {}),
          ...(many ? { variants: options } : {}),
        });
      }}
    >
      <fieldset disabled={create.isPending}>
        <label>
          Product name
          <input
            required
            maxLength={255}
            value={draft.title}
            onChange={e => change({ title: e.target.value })}
          />
        </label>
        <label>
          Description
          <textarea
            rows={3}
            maxLength={10000}
            value={draft.description}
            onChange={e => change({ description: e.target.value })}
          />
        </label>
        <label>
          Photo (optional)
          <input
            type="file"
            accept="image/*"
            onChange={e => void photo(e.target.files?.[0])}
          />
          {upload.isPending && <small role="status">Uploading…</small>}
        </label>
        {draft.imageUrl && (
          <img className="v3-catalogue-image" src={draft.imageUrl} alt="" />
        )}
        {photoError && <p role="alert">{photoError}</p>}
        {draft.options.map((option, index) => (
          <fieldset key={index} className={many ? "v3-panel" : undefined}>
            {many && <legend>Option {index + 1}</legend>}
            {many && (
              <label>
                Option name
                <input
                  required
                  maxLength={255}
                  placeholder="Size 3"
                  value={option.name}
                  onChange={e => changeOption(index, { name: e.target.value })}
                />
              </label>
            )}
            <label>
              Price · {currency}
              <input
                type="number"
                inputMode="decimal"
                required
                min="0.01"
                step="0.01"
                value={option.price}
                onChange={e => changeOption(index, { price: e.target.value })}
              />
            </label>
            <label>
              Stock
              <input
                type="number"
                inputMode="numeric"
                required
                min="0"
                max="1000000"
                step="1"
                value={option.stock}
                onChange={e => changeOption(index, { stock: e.target.value })}
              />
            </label>
            {many && (
              <Action
                tone="quiet"
                onClick={() =>
                  change({
                    options: draft.options.filter((_, i) => i !== index),
                  })
                }
              >
                Remove option
              </Action>
            )}
          </fieldset>
        ))}
        {draft.options.length < 50 && (
          <Action
            tone="secondary"
            onClick={() =>
              change({ options: [...draft.options, emptyOption()] })
            }
          >
            {many ? "Add another option" : "Add sizes or other options"}
          </Action>
        )}
        <label>
          How customers get it
          <select
            value={draft.fulfillmentType}
            onChange={e =>
              change({
                fulfillmentType: e.target.value as typeof draft.fulfillmentType,
              })
            }
          >
            <option value="delivery">Delivery</option>
            <option value="pickup">Pickup</option>
            <option value="both">Delivery or pickup</option>
            <option value="digital">Digital</option>
          </select>
        </label>
        {delivers && (
          <label>
            Delivery price for each item · {currency}
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={draft.delivery}
              onChange={e => change({ delivery: e.target.value })}
            />
            <small>
              Two items cost this twice. Leave it empty to decide when you
              publish.
            </small>
          </label>
        )}
        {create.error && <p role="alert">{create.error.message}</p>}
        <Action type="submit" disabled={upload.isPending}>
          {create.isPending ? "Saving…" : "Save product"}
        </Action>
      </fieldset>
      {saved && (
        <Panel>
          <p role="status">{saved} is saved, hidden for now.</p>
          <ActionLink href="/merchant/products" tone="primary">
            Choose what to sell
          </ActionLink>
        </Panel>
      )}
    </form>
  );
}
