"""
MH US Returns dashboard - data refresh.

Reads the channel return workbooks + SKU master + Wayfair photo report,
cleans and normalises them, and writes:
  site/data/dashboard.json   compact cubes the web dashboard filters client-side
  site/data/photos.json      Wayfair incident photos grouped by SKU
  site/downloads/MH_US_Returns_Report.xlsx   Excel report with native charts

Usage:
  python scripts/build_data.py [--source "G:/My Drive/Dashboards/MH Returns/US"] [--no-cache]
The source folder can also be set with the MH_RETURNS_SOURCE environment variable.
"""
import argparse
import json
import os
import pickle
import re
import sys
import time
from datetime import datetime
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
CACHE = ROOT / ".cache"
DEFAULT_SOURCE = os.environ.get("MH_RETURNS_SOURCE", "G:/My Drive/Dashboards/MH Returns/US")

# Fixed display orders
CHANNEL_ORDER = ["Wayfair", "Amazon", "Overstock", "Home Depot", "Lowes", "Walmart"]
# SKUs whose priority is NA/blank ("Unassigned") and returns typed "Unspecified" are excluded from every output.
PRIORITY_ORDER = ["High", "Mid", "Low", "New Launches", "Dead"]
RTYPE_ORDER = ["Incident", "Buyer remorse"]
ZONE_ORDER = ["SouthEast", "Northeast", "MidWest", "California", "West", "SouthWest", "Canada", "Other"]
REASON_ORDER = [
    "Damaged", "Defective / quality", "Missing parts", "Wrong item shipped",
    "Not as described", "Lost / not delivered", "Changed mind / unwanted", "Other / unspecified",
]

t0 = time.time()


def log(msg):
    print(f"[{time.time() - t0:6.1f}s] {msg}", flush=True)


# ----------------------------------------------------------------------------- helpers
def norm_sku(s):
    if s is None or (isinstance(s, float) and pd.isna(s)):
        return ""
    return re.sub(r"\s+", "", str(s)).upper()


def fix_text(s):
    if s is None or (isinstance(s, float) and pd.isna(s)):
        return ""
    s = str(s)
    s = s.replace("D\ufffdcor", "Décor")
    s = s.replace("\u201cK\ufffd\x9d", "\u201cK\u201d")
    s = re.sub(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\ufffd]", "", s)
    return s.strip()


def po_str(v):
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return ""
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v).strip()


def to_month(series):
    d = pd.to_datetime(series, errors="coerce")
    return d.dt.strftime("%Y-%m")


def num(series):
    return pd.to_numeric(series, errors="coerce").fillna(0)


def clean_zone(z):
    z = str(z).strip()
    for known in ZONE_ORDER[:-1]:
        if z.lower() == known.lower():
            return known
    return "Other"


def reason_group(raw):
    r = str(raw).strip().lower()
    if r.startswith("cr-"):
        r = r[3:]
    r = r.replace("_", " ")
    if r in ("", "0", "nan", "-", "no return", "no returns"):
        return "Other / unspecified"
    rules = [
        ("Lost / not delivered", ["lost", "return to sender", "undeliverable", "never arrived", "delivered but missing",
                                  "tracking", "refused", "wrong address", "missed estimated", "arrived too late",
                                  "arrived later", "carrier delivered"]),
        ("Damaged", ["damag"]),
        ("Defective / quality", ["defect", "quality", "recall", "complaint"]),
        ("Missing parts", ["missing", "incomplete", "hardware"]),
        ("Wrong item shipped", ["mis-ship", "misship", "wrong item", "switcheroo", "incorrect item", "vendor err",
                                "mis-label", "received the wrong", "extra item"]),
        ("Not as described", ["mis-information", "not as described", "different from website", "misunderstood",
                              "color", "bad-desc", "pg-bad"]),
        ("Changed mind / unwanted", ["remorse", "changed", "no longer", "unwanted", "customer choice", "price",
                                    "elsewhere", "ordered wrong", "ordered incorrectly", "fit", "too large",
                                    "too small", "too-large", "too-small", "wrong size", "not compatible",
                                    "misordered", "bought somewhere", "in person", "unauthorized", "found"]),
    ]
    for group, keys in rules:
        if any(k in r for k in keys):
            return group
    return "Other / unspecified"


def rtype_from_group(group):
    if group == "Changed mind / unwanted":
        return "Buyer remorse"
    if group == "Other / unspecified":
        return "Unspecified"
    return "Incident"


# ----------------------------------------------------------------------------- reading
def read_sheet(src, fname, sheet, use_cache):
    path = Path(src) / fname
    if not path.exists():
        raise FileNotFoundError(f"Missing source file: {path}")
    key = re.sub(r"[^A-Za-z0-9]+", "_", f"{fname}_{sheet}")
    cpath = CACHE / f"{key}.pkl"
    mtime = path.stat().st_mtime
    if use_cache and cpath.exists():
        with open(cpath, "rb") as fh:
            cached_mtime, df = pickle.load(fh)
        if cached_mtime == mtime:
            log(f"cache  {fname} [{sheet}] {len(df):,} rows")
            return df
    engine = None
    try:
        import python_calamine  # noqa: F401  (much faster if installed)
        engine = "calamine"
    except ImportError:
        pass
    df = pd.read_excel(path, sheet_name=sheet, engine=engine)
    df.columns = [str(c).strip() for c in df.columns]
    log(f"read   {fname} [{sheet}] {len(df):,} rows")
    CACHE.mkdir(exist_ok=True)
    with open(cpath, "wb") as fh:
        pickle.dump((mtime, df), fh)
    return df


def channel_frames(src, use_cache):
    """Return (sales, returns) long tables across all channels."""
    sales, rets = [], []

    def add(channel, df, units_col, sales_col, flag_col, rq_col, ramt_col, reason_col, rtype=None,
            po_col="P.O. Number", comment_col=None):
        df = df[df["SKU"].notna() & (df["SKU"].astype(str).str.strip() != "")].copy()
        df = df[pd.to_datetime(df["PO Date"], errors="coerce").notna()]
        base = pd.DataFrame({
            "channel": channel if isinstance(channel, str) else channel(df),
            "month": to_month(df["PO Date"]),
            "sku": df["SKU"].map(norm_sku),
            "zone": df["Zone"].map(clean_zone),
        })
        if units_col:
            s = base.copy()
            s["units"] = num(df[units_col])
            s["sales"] = num(df[sales_col])
            sales.append(s)
        is_ret = df[flag_col].astype(str).str.strip().str.lower().eq("yes")
        r = base[is_ret].copy()
        r["units"] = num(df.loc[is_ret, rq_col])
        r["amount"] = num(df.loc[is_ret, ramt_col])
        r["reason_raw"] = df.loc[is_ret, reason_col].map(fix_text) if reason_col else ""
        r["reason"] = r["reason_raw"].map(reason_group)
        r["rtype"] = rtype if rtype else r["reason"].map(rtype_from_group)
        # Order-level detail - used only in the local (unpublished) full Excel report.
        r["po"] = df.loc[is_ret, po_col].map(po_str) if po_col in df.columns else ""
        r["po_date"] = pd.to_datetime(df.loc[is_ret, "PO Date"], errors="coerce").dt.date
        r["comment"] = df.loc[is_ret, comment_col].map(fix_text) if comment_col and comment_col in df.columns else ""
        rets.append(r)

    wf = read_sheet(src, "Wayfair US Incident Return.xlsx", "For Dashboard", use_cache)
    add("Wayfair", wf, "Quantity", "Subtotal Sales", "Return", "Returned Units", "Returns Amount", "Incident Type",
        rtype="Incident", comment_col="Comments")
    wr = read_sheet(src, "Wayfair Buyer Remorse.xlsx", "Master WF", use_cache)
    # Sales already counted from the incident file (same POs) - only take remorse returns here.
    add("Wayfair", wr, None, None, "Remorse", "Return Qty", "Returns Amt", "Return Reason Name", rtype="Buyer remorse",
        po_col="PO Number", comment_col="Customer Return Comment")
    rets[-1].loc[rets[-1]["reason"] == "Other / unspecified", "reason"] = "Changed mind / unwanted"

    az = read_sheet(src, "Amazon Returns 2025.xlsx", "Master", use_cache)
    add("Amazon", az, "Quantity", "Subtotal Sales", "PO Return", "Returned Units", "Returns Amount", "Incident Type",
        comment_col="Comments")
    ov = read_sheet(src, "Overstock Returns.xlsx", "Sheet1", use_cache)
    add("Overstock", ov, "Quantity", "Subtotal Sales", "Return", "Returned Units", "Returns Amount", "Return Reason")
    th = read_sheet(src, "THD and Lowes Returns.xlsx", "Sheet1", use_cache)
    add(lambda d: d["Sales Channel"].astype(str).str.strip(), th, "Quantity", "Subtotal Sales", "Return",
        "Returned Units", "Returns Amount", "Return Reason")
    wm = read_sheet(src, "Walmart Return.xlsx", "Sheet1", use_cache)
    add("Walmart", wm, "Quantity", "Subtotal Sales", "Return", "Returned Units", "Returns Amount", "Return Reason")

    sales, rets = pd.concat(sales, ignore_index=True), pd.concat(rets, ignore_index=True)
    # End the data at Wayfair's last month (the main channel) so a few early orders from smaller
    # channels don't create a near-empty trailing month.
    cutoff = sales.loc[sales["channel"] == "Wayfair", "month"].max()
    late_s, late_r = (sales["month"] > cutoff).sum(), (rets["month"] > cutoff).sum()
    if late_s or late_r:
        log(f"cutoff {cutoff}: dropping {late_s} sales / {late_r} return lines dated after it")
    return sales[sales["month"] <= cutoff], rets[rets["month"] <= cutoff]


def sku_master(src, use_cache):
    m = read_sheet(src, "SKU Details and Priority - 2025.xlsx", "Sheet1", use_cache)
    out = pd.DataFrame({
        "sku": m["SKU"].map(norm_sku),
        "category": m["Category"].map(fix_text).replace("", "Uncategorised"),
        "priority": m["Priority"].map(fix_text),
        "name": m["Listing Name"].map(fix_text) if "Listing Name" in m.columns else "",
        "vendor": m["Vendor"].map(fix_text).replace("", "Unknown") if "Vendor" in m.columns else "Unknown",
    })
    out.loc[~out["priority"].isin(PRIORITY_ORDER), "priority"] = "Unassigned"
    out = out[out["sku"] != ""].drop_duplicates("sku")
    return out.set_index("sku")


def photos(src):
    p = Path(src) / "Wayfair Photos" / "Wayfair Photos Report.xlsx"
    if not p.exists():
        log("photos report not found - skipping")
        return {}, pd.DataFrame()
    df = pd.read_excel(p)
    df.columns = [str(c).strip() for c in df.columns]
    df["sku"] = df["Part Number"].map(norm_sku)
    df["date"] = pd.to_datetime(df["Delivery Date"], errors="coerce")
    df["po"] = df["PO Number"].map(po_str)
    df["type"] = df["Incident Type"].map(fix_text)
    df["comment"] = df["Comment"].map(fix_text).str.strip('"')
    df["url"] = df["Photo"].astype(str).str.strip()
    df = df[df["Photo"].notna() & (df["sku"] != "")].sort_values("date", ascending=False)
    out = {}
    for sku, g in df.groupby("sku", sort=False):
        # Published to the public site: no PO numbers.
        items = [{
            "d": r.date.strftime("%Y-%m-%d") if pd.notna(r.date) else "",
            "t": r.type, "c": r.comment[:240], "u": r.url,
        } for r in g.head(60).itertuples()]
        out[sku] = {"n": int(len(g)), "items": items}
    log(f"photos {len(df):,} photos across {len(out):,} SKUs")
    return out, df


# ----------------------------------------------------------------------------- outputs
def build_json(sales, rets, master, photo_counts, generated):
    months = sorted(set(sales["month"]) | set(rets["month"]))
    channels = [c for c in CHANNEL_ORDER if c in set(sales["channel"]) | set(rets["channel"])]
    channels += sorted((set(sales["channel"]) | set(rets["channel"])) - set(channels))
    skus = sorted(set(sales["sku"]) | set(rets["sku"]))
    used = master.loc[master.index.intersection(skus)]
    cats = sorted(set(used["category"]))
    vendors = sorted(set(used["vendor"]) - {"Unknown"}, key=str.lower) + (["Unknown"] if "Unknown" in set(used["vendor"]) else [])
    idx = lambda lst: {v: i for i, v in enumerate(lst)}  # noqa: E731
    mi, ci, si, zi, cti, pi = idx(months), idx(channels), idx(skus), idx(ZONE_ORDER), idx(cats), idx(PRIORITY_ORDER)
    ri, rti, vi = idx(REASON_ORDER), idx(RTYPE_ORDER), idx(vendors)

    sku_meta = []
    for s in skus:
        if s in master.index:
            row = master.loc[s]
            sku_meta.append([s, cti[row["category"]], pi[row["priority"]], row["name"], photo_counts.get(s, 0),
                             vi[row["vendor"]]])
        else:  # cannot happen: main() keeps only SKUs present in the master with a priority
            raise ValueError(f"SKU {s} missing from SKU master")

    sg = sales.groupby(["month", "channel", "sku", "zone"], as_index=False)[["units", "sales"]].sum()
    sg = sg[(sg["units"] != 0) | (sg["sales"] != 0)]
    sales_rows = [[mi[r.month], ci[r.channel], si[r.sku], zi[r.zone], round(float(r.units), 2), round(float(r.sales), 2)]
                  for r in sg.itertuples()]
    rg = rets.groupby(["month", "channel", "sku", "zone", "rtype", "reason"], as_index=False)[["units", "amount"]].sum()
    ret_rows = [[mi[r.month], ci[r.channel], si[r.sku], zi[r.zone], rti[r.rtype], ri[r.reason],
                 round(float(r.units), 2), round(float(r.amount), 2)] for r in rg.itertuples()]

    matched = sales["sku"].isin(master.index)
    return {
        "generated": generated,
        "meta": {
            "first_month": months[0], "last_month": months[-1],
            "sales_lines": int(len(sales)), "return_lines": int(len(rets)),
            "sku_match_pct": round(100 * float(matched.mean()), 1),
            "unmatched_skus": sorted(set(sales.loc[~matched, "sku"]))[:200],
        },
        "dims": {
            "months": months, "channels": channels, "zones": ZONE_ORDER, "categories": cats,
            "priorities": PRIORITY_ORDER, "reasons": REASON_ORDER, "rtypes": RTYPE_ORDER, "vendors": vendors,
            "skus": sku_meta,  # [sku, catIdx, priIdx, name, photoCount, vendorIdx]
        },
        "sales": sales_rows,     # [month, channel, sku, zone, units, sales]
        "returns": ret_rows,     # [month, channel, sku, zone, rtype, reason, units, amount]
    }


def build_excel(sales, rets, master, path, generated, photo_df=None, full=False):
    """full=True adds order-level sheets (PO numbers, comments) - for the local report only, never published."""
    def enrich(df):
        df = df.copy()
        df["category"] = df["sku"].map(master["category"]).fillna("Uncategorised")
        df["priority"] = df["sku"].map(master["priority"]).fillna("Unassigned")
        df["vendor"] = df["sku"].map(master["vendor"]).fillna("Unknown")
        return df

    s, r = enrich(sales), enrich(rets)

    def summary(by, order=None):
        a = s.groupby(by)[["units", "sales"]].sum()
        b = r.groupby(by)[["units", "amount"]].sum().rename(columns={"units": "ret_units", "amount": "ret_amount"})
        t = a.join(b, how="outer").fillna(0)
        t["rate"] = (t["ret_units"] / t["units"]).where(t["units"] > 0, 0)
        t["amt_rate"] = (t["ret_amount"] / t["sales"]).where(t["sales"] > 0, 0)
        if order:
            t = t.reindex([o for o in order if o in t.index])
        return t.reset_index()

    by_month = summary("month").sort_values("month")
    by_channel = summary("channel", CHANNEL_ORDER)
    by_priority = summary("priority", PRIORITY_ORDER)
    by_cat = summary("category").sort_values("ret_units", ascending=False)
    by_zone = summary("zone", ZONE_ORDER)
    by_vendor = summary("vendor").sort_values("ret_units", ascending=False)
    by_reason = r.groupby("reason")[["units", "amount"]].sum().reindex(REASON_ORDER).fillna(0).reset_index()
    by_reason["share"] = by_reason["units"] / max(by_reason["units"].sum(), 1)
    sku_t = summary("sku")
    sku_t["category"] = sku_t["sku"].map(master["category"]).fillna("Uncategorised")
    sku_t["priority"] = sku_t["sku"].map(master["priority"]).fillna("Unassigned")
    sku_t["name"] = sku_t["sku"].map(master["name"]).fillna("")
    sku_t["vendor"] = sku_t["sku"].map(master["vendor"]).fillna("Unknown")
    top_reason = r.groupby(["sku", "reason"])["units"].sum().reset_index().sort_values("units", ascending=False) \
        .drop_duplicates("sku").set_index("sku")["reason"]
    sku_t["top_reason"] = sku_t["sku"].map(top_reason).fillna("")
    sku_t = sku_t.sort_values("ret_units", ascending=False)

    path.parent.mkdir(parents=True, exist_ok=True)
    with pd.ExcelWriter(path, engine="xlsxwriter") as xw:
        wb = xw.book
        F = {
            "title": wb.add_format({"bold": True, "font_size": 16}),
            "muted": wb.add_format({"font_color": "#52514e"}),
            "hdr": wb.add_format({"bold": True, "bg_color": "#f0efec", "bottom": 1, "border_color": "#c3c2b7"}),
            "int": wb.add_format({"num_format": "#,##0"}),
            "usd": wb.add_format({"num_format": "$#,##0"}),
            "pct": wb.add_format({"num_format": "0.0%"}),
            "kpi_l": wb.add_format({"font_color": "#52514e"}),
            "kpi_int": wb.add_format({"bold": True, "font_size": 14, "num_format": "#,##0"}),
            "kpi_usd": wb.add_format({"bold": True, "font_size": 14, "num_format": "$#,##0"}),
            "kpi_pct": wb.add_format({"bold": True, "font_size": 14, "num_format": "0.0%"}),
        }
        BLUE = "#2a78d6"

        def write_table(df, sheet, cols, start_row=0):
            """cols: list of (field, header, fmt, width)"""
            ws = wb.get_worksheet_by_name(sheet) or wb.add_worksheet(sheet)
            for j, (_, h, _, w) in enumerate(cols):
                ws.write(start_row, j, h, F["hdr"])
                ws.set_column(j, j, w)
            for i, row in enumerate(df.itertuples(index=False), start=start_row + 1):
                rowd = row._asdict()
                for j, (f, _, fmt, _) in enumerate(cols):
                    v = rowd[f]
                    ws.write(i, j, v, F[fmt]) if fmt else ws.write(i, j, v)
            ws.freeze_panes(start_row + 1, 0)
            return ws, start_row + 1, start_row + len(df)

        def bar_chart(sheet, cat_col, val_col, r0, r1, title, kind="bar", num_fmt="0.0%", color=BLUE, sub=None):
            ch = wb.add_chart({"type": kind, **({"subtype": sub} if sub else {})})
            ch.add_series({
                "name": title,
                "categories": [sheet, r0, cat_col, r1, cat_col],
                "values": [sheet, r0, val_col, r1, val_col],
                "fill": {"color": color}, "border": {"none": True}, "gap": 80,
                **({"line": {"color": color, "width": 2}, "marker": {"type": "none"}} if kind == "line" else {}),
            })
            ch.set_title({"name": title, "name_font": {"size": 11, "bold": True}})
            ch.set_legend({"none": True})
            axis = {"num_format": num_fmt, "major_gridlines": {"visible": True, "line": {"color": "#e1e0d9"}},
                    "line": {"none": True}}
            if kind == "bar":
                ch.set_x_axis(axis)
                ch.set_y_axis({"reverse": True, "line": {"color": "#c3c2b7"}})
            else:
                ch.set_y_axis(axis)
                ch.set_x_axis({"line": {"color": "#c3c2b7"}})
            ch.set_chartarea({"border": {"none": True}})
            ch.set_size({"width": 620, "height": 320})
            return ch

        std = [("units", "Units sold", "int", 12), ("sales", "Sales $", "usd", 14), ("ret_units", "Returned units", "int", 15),
               ("ret_amount", "Returns $", "usd", 13), ("rate", "Return rate (units)", "pct", 18),
               ("amt_rate", "Return rate ($)", "pct", 15)]

        ws = wb.add_worksheet("Summary")  # first tab; charts are inserted once data sheets exist
        # Data sheets
        write_table(by_month, "By Month", [("month", "Month", None, 10)] + std)
        write_table(by_channel, "By Channel", [("channel", "Channel", None, 14)] + std)
        write_table(by_priority, "By Priority", [("priority", "Priority", None, 14)] + std)
        write_table(by_cat, "By Category", [("category", "Category", None, 34)] + std)
        write_table(by_zone, "By Zone", [("zone", "Zone", None, 14)] + std)
        write_table(by_vendor, "By Vendor", [("vendor", "Vendor", None, 24)] + std)
        write_table(by_reason, "By Reason", [("reason", "Reason group", None, 26), ("units", "Returned units", "int", 15),
                                              ("amount", "Returns $", "usd", 13), ("share", "Share of returns", "pct", 16)])
        write_table(sku_t, "By SKU", [("sku", "SKU", None, 18), ("name", "Product", None, 40),
                                      ("category", "Category", None, 26), ("priority", "Priority", None, 12),
                                      ("vendor", "Vendor", None, 18), ("top_reason", "Top reason", None, 22)] + std)
        if full:
            lines = r.copy()
            lines["name"] = lines["sku"].map(master["name"]).fillna("")
            lines["po_date"] = lines["po_date"].astype(str)
            lines = lines.sort_values(["po_date", "channel"], ascending=[False, True])
            write_table(lines, "Return Lines", [
                ("channel", "Channel", None, 12), ("po", "PO Number", None, 22), ("po_date", "PO Date", None, 11),
                ("sku", "SKU", None, 18), ("name", "Product", None, 36), ("category", "Category", None, 24),
                ("priority", "Priority", None, 11), ("vendor", "Vendor", None, 16), ("zone", "Zone", None, 11),
                ("rtype", "Return type", None, 14),
                ("reason", "Reason group", None, 22), ("reason_raw", "Reason (as reported)", None, 34),
                ("units", "Returned units", "int", 14), ("amount", "Returns $", "usd", 12),
                ("comment", "Comment", None, 60)])
            if photo_df is not None and len(photo_df):
                ph = photo_df.copy()
                ph["d"] = ph["date"].dt.strftime("%Y-%m-%d").fillna("")
                write_table(ph, "Incident Photos", [
                    ("sku", "SKU", None, 18), ("po", "PO Number", None, 14), ("d", "Delivery date", None, 12),
                    ("type", "Incident type", None, 18), ("comment", "Comment", None, 60), ("url", "Photo link", None, 60)])

        # Summary sheet with KPIs + charts
        ws.activate()
        ws.set_column(0, 0, 22)
        ws.set_column(1, 12, 13)
        ws.write(0, 0, "MH US Returns Report", F["title"])
        ws.write(1, 0, f"PO dates {by_month['month'].iloc[0]} to {by_month['month'].iloc[-1]}  ·  refreshed {generated}",
                 F["muted"])
        tot_u, tot_s = by_channel["units"].sum(), by_channel["sales"].sum()
        tot_ru, tot_ra = by_channel["ret_units"].sum(), by_channel["ret_amount"].sum()
        kpis = [("Units sold", tot_u, "kpi_int"), ("Sales", tot_s, "kpi_usd"), ("Returned units", tot_ru, "kpi_int"),
                ("Returns $", tot_ra, "kpi_usd"), ("Return rate (units)", tot_ru / tot_u if tot_u else 0, "kpi_pct"),
                ("Return rate ($)", tot_ra / tot_s if tot_s else 0, "kpi_pct")]
        for j, (label, v, fmt) in enumerate(kpis):
            ws.write(3, j * 2, label, F["kpi_l"])
            ws.write(4, j * 2, v, F[fmt])

        n = lambda df: len(df)  # noqa: E731
        ws.insert_chart("A7", bar_chart("By Month", 0, 5, 1, n(by_month), "Return rate by month", kind="line"))
        ws.insert_chart("H7", bar_chart("By Channel", 0, 5, 1, n(by_channel), "Return rate by channel"))
        ws.insert_chart("A24", bar_chart("By Priority", 0, 5, 1, n(by_priority), "Return rate by priority"))
        ws.insert_chart("H24", bar_chart("By Reason", 0, 1, 1, n(by_reason), "Returned units by reason", num_fmt="#,##0"))
        top_c = min(15, n(by_cat))
        ws.insert_chart("A41", bar_chart("By Category", 0, 3, 1, top_c, "Returned units - top categories", num_fmt="#,##0"))
        ws.insert_chart("H41", bar_chart("By Zone", 0, 5, 1, n(by_zone), "Return rate by zone"))
        ws.write(58, 0, "Return rate = returned units ÷ units sold, by PO date. Wayfair returns combine incident and "
                        "buyer-remorse files. See the By … sheets for the numbers behind each chart.", F["muted"])
    log(f"excel  {path.relative_to(ROOT)}")


# ----------------------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default=DEFAULT_SOURCE)
    ap.add_argument("--no-cache", action="store_true")
    a = ap.parse_args()
    src = a.source
    log(f"source {src}")

    sales, rets = channel_frames(src, not a.no_cache)
    master = sku_master(src, not a.no_cache)
    ph, photo_df = photos(src)

    # Keep only SKUs with an assigned priority, and drop "Unspecified" return types.
    keep = set(master.index[master["priority"].isin(PRIORITY_ORDER)])
    s_out, r_out = ~sales["sku"].isin(keep), ~rets["sku"].isin(keep)
    r_uns = rets["rtype"] == "Unspecified"
    log(f"excluded (priority NA/blank or SKU not in master): {sales.loc[s_out, 'sku'].nunique():,} SKUs, "
        f"{sales.loc[s_out, 'units'].sum():,.0f} units sold, {rets.loc[r_out, 'units'].sum():,.0f} returned")
    log(f"excluded (return type Unspecified): {rets.loc[r_uns & ~r_out, 'units'].sum():,.0f} returned units")
    sales, rets = sales[~s_out], rets[~r_out & ~r_uns]
    master = master[master["priority"].isin(PRIORITY_ORDER)]
    ph = {k: v for k, v in ph.items() if k in keep}
    if len(photo_df):
        photo_df = photo_df[photo_df["sku"].isin(keep)]
    generated = datetime.now().strftime("%Y-%m-%d %H:%M")

    log(f"sales lines {len(sales):,}  units {sales['units'].sum():,.0f}  ${sales['sales'].sum():,.0f}")
    log(f"return lines {len(rets):,}  units {rets['units'].sum():,.0f}  ${rets['amount'].sum():,.0f}")
    for ch in CHANNEL_ORDER:
        su = sales.loc[sales.channel == ch, "units"].sum()
        ru = rets.loc[rets.channel == ch, "units"].sum()
        log(f"  {ch:<11} sold {su:>9,.0f}  returned {ru:>7,.0f}  rate {ru / su if su else 0:6.2%}")
    log("return reasons:\n" + rets.groupby(["reason"])["units"].sum().reindex(REASON_ORDER).to_string())
    unmapped = rets.loc[rets["reason"] == "Other / unspecified", "reason_raw"].value_counts().head(15)
    log("raw reasons mapped to Other / unspecified:\n" + unmapped.to_string())

    data = build_json(sales, rets, master, {k: v["n"] for k, v in ph.items()}, generated)
    log(f"SKU match to master: {data['meta']['sku_match_pct']}% of sales lines; "
        f"{len(data['meta']['unmatched_skus'])} unmatched SKUs")
    out = SITE / "data"
    out.mkdir(parents=True, exist_ok=True)
    (out / "dashboard.json").write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    (out / "photos.json").write_text(json.dumps(ph, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    for f in ("dashboard.json", "photos.json"):
        log(f"wrote  site/data/{f}  {(out / f).stat().st_size / 1e6:.2f} MB")
    log(f"sales cube rows {len(data['sales']):,}  returns cube rows {len(data['returns']):,}")

    # Public report (published with the site): summaries and charts only.
    build_excel(sales, rets, master, SITE / "downloads" / "MH_US_Returns_Report.xlsx", generated)
    # Full report with PO numbers and comments: stays local (reports/ is git-ignored).
    build_excel(sales, rets, master, ROOT / "reports" / "MH_US_Returns_Report_Full.xlsx", generated,
                photo_df=photo_df, full=True)
    log("done")


if __name__ == "__main__":
    sys.exit(main())
