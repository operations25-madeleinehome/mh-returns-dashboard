# MH US Returns dashboard

Live site: https://operations25-madeleinehome.github.io/mh-returns-dashboard/

## Refresh the dashboard

1. Update the Excel files in Google Drive under **My Drive › Dashboards › MH Returns › US**.
2. On GitHub, open **Actions › Refresh dashboard › Run workflow**.

The workflow takes about 3 minutes. It:

1. downloads the workbooks from Google Drive
2. runs `scripts/build_data.py`
3. publishes the site to GitHub Pages
4. saves the full report with PO numbers (`MH_US_Returns_Report_Full.xlsx`) back to **Dashboards › MH Returns › Github › reports** in Drive

The workflow also runs on every push of dashboard code to `main`.

The generated data (`site/data`, `site/downloads`) is not stored in git. It's rebuilt on every run.

## Google Drive access (one-time setup)

The workflow reads Drive through [rclone](https://rclone.org). The repo secret **`RCLONE_CONF`** holds an rclone config with a remote named `gdrive`, which is authorised with the Google account that owns the files.

To create or renew it on a Windows PC:

```powershell
winget install Rclone.Rclone
```
Open a new terminal, then authorise Google Drive. Your browser opens for sign-in:
```powershell
rclone config create gdrive drive scope=drive
```
Copy the config into the GitHub secret:
```powershell
Get-Content (rclone config file | Select-Object -Last 1) -Raw | gh secret set RCLONE_CONF -R operations25-madeleinehome/mh-returns-dashboard
```

## Data rules

- **Return rate:** returned units ÷ units sold, by PO month.
- **Wayfair sales** come from the incident file. Its returns combine the incident file and the buyer-remorse file.
- **Data end date:** the data stops at Wayfair's last PO month.
- **SKUs without a priority** (`NA` or blank in *SKU Details and Priority - 2025.xlsx*, Sheet1) are excluded everywhere.
- **"Unspecified" return types** are excluded.
- **PO numbers** never go to the public site. They appear only in the full report saved to Drive.

## Run locally (optional)

```powershell
python scripts/build_data.py
python -m http.server 8765 --directory site
```
