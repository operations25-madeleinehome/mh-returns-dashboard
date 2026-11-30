# MH US Returns dashboard (prototype)

A static web dashboard for US returns across Wayfair, Amazon, Overstock, Home Depot, Lowes and Walmart, built from the workbooks in `G:\My Drive\Dashboards\MH Returns\US`.

## Refresh the data

```powershell
python scripts/build_data.py
```

This reads the channel workbooks, the SKU priority master and the Wayfair photo report, then writes:

- `site/data/dashboard.json`: compact data cubes that the page filters in the browser
- `site/data/photos.json`: Wayfair incident photos grouped by SKU
- `site/downloads/MH_US_Returns_Report.xlsx`: an Excel report with native charts (Summary sheet plus By Month, Channel, Priority, Category, Zone, Reason and SKU sheets)

The first run takes about 2 minutes. Later runs reuse `.cache/` for any file that hasn't changed. Pass `--source <folder>` or set `MH_RETURNS_SOURCE` to read from a different folder.

A **full report with PO numbers, comments and photo links** is also written to `reports/MH_US_Returns_Report_Full.xlsx`. It is git-ignored and never published.

## Publish to the website

```powershell
.\publish.ps1
```

This rebuilds the data, commits `site/` and pushes. The **Deploy dashboard** GitHub Action then republishes GitHub Pages in about a minute. The site is public, so the published data leaves out PO numbers, and `noindex` plus `robots.txt` keep it out of search engines.

## View locally

```powershell
python -m http.server 8765 --directory site
```

Then open http://localhost:8765.

## Rules the data follows

- **Return rate:** returned units ÷ units sold, by PO month.
- **Wayfair sales** come from the incident file. Its returns combine the incident file and the buyer-remorse file.
- **Data end date:** the data stops at Wayfair's last PO month.
- **SKUs** are normalised: spaces are removed and letters uppercased. For example, `MH- ST-107` becomes `MH-ST-107`.
- **Raw return reasons** are mapped into 8 groups (`reason_group()` in the script).
- **Return type:** Wayfair labels incident vs buyer remorse at source. Other channels are classified from the reason group.
