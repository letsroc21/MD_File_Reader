import { isPlainObject } from "./frontMatter";

type FrontMatterBlockProps = {
  data: unknown;
  raw: string;
  onHide: () => void;
};

function formatScalar(value: unknown): string {
  if (value === null || value === undefined) {
    return "—";
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? String(value) : value.toISOString().slice(0, 10);
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  return String(value);
}

function YamlValue({ value }: { value: unknown }) {
  if (value === null || value === undefined) {
    return <span className="fm-empty">—</span>;
  }
  if (Array.isArray(value)) {
    const scalars = value.every(
      (item) => item === null || ["string", "number", "boolean"].includes(typeof item) || item instanceof Date,
    );
    if (scalars) {
      return (
        <ul className="fm-chips">
          {value.map((item, index) => (
            <li key={index}>{formatScalar(item)}</li>
          ))}
        </ul>
      );
    }
    return (
      <div className="fm-stack">
        {value.map((item, index) => (
          <div key={index} className="fm-nested">
            <YamlValue value={item} />
          </div>
        ))}
      </div>
    );
  }
  if (isPlainObject(value)) {
    return (
      <div className="fm-nested">
        <FrontMatterGrid data={value} />
      </div>
    );
  }
  const text = formatScalar(value);
  const multiline = text.includes("\n");
  return <span className={multiline ? "fm-multiline" : "fm-scalar"}>{text}</span>;
}

function FrontMatterGrid({ data }: { data: Record<string, unknown> }) {
  const entries = Object.entries(data);
  if (!entries.length) {
    return <p className="fm-empty">Empty</p>;
  }
  return (
    <dl className="fm-grid">
      {entries.map(([key, value]) => (
        <div key={key} className="fm-row">
          <dt>{key}</dt>
          <dd>
            <YamlValue value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default function FrontMatterBlock({ data, raw, onHide }: FrontMatterBlockProps) {
  const structured = isPlainObject(data) || Array.isArray(data);
  return (
    <section className="front-matter" aria-label="YAML front matter">
      <header className="front-matter-head">
        <span>Front matter</span>
        <button type="button" onClick={onHide}>
          Hide
        </button>
      </header>
      {structured ? (
        Array.isArray(data) ? (
          <YamlValue value={data} />
        ) : (
          <FrontMatterGrid data={data as Record<string, unknown>} />
        )
      ) : (
        <pre className="fm-raw">{typeof data === "string" ? data : raw}</pre>
      )}
    </section>
  );
}
