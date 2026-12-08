use crate::storage::has_extension;
use std::fs;
use std::path::Path;

const UTF8_BYTE_ORDER_MARK: [u8; 3] = [0xef, 0xbb, 0xbf];

#[tauri::command]
pub fn save_report_pdf(path: String, bytes: Vec<u8>) -> Result<(), String> {
    let output_path = Path::new(&path);

    if !has_extension(output_path, "pdf") {
        return Err("The report file must use the .pdf extension.".to_string());
    }

    if !bytes.starts_with(b"%PDF") {
        return Err("The generated report is not a valid PDF document.".to_string());
    }

    fs::write(output_path, bytes).map_err(|error| format!("Failed to save the PDF report: {error}"))
}

#[tauri::command]
pub fn save_audit_history_csv(path: String, bytes: Vec<u8>) -> Result<(), String> {
    let output_path = Path::new(&path);

    if !has_extension(output_path, "csv") {
        return Err("The audit history file must use the .csv extension.".to_string());
    }

    let csv_bytes = bytes
        .strip_prefix(&UTF8_BYTE_ORDER_MARK)
        .unwrap_or(bytes.as_slice());
    let csv = std::str::from_utf8(csv_bytes)
        .map_err(|_| "The generated audit history is not valid UTF-8 text.".to_string())?;

    if !csv.starts_with("\"Project\",\"Timestamp (UTC)\"") || csv.lines().count() < 2 {
        return Err("The generated audit history is not a valid CSV document.".to_string());
    }

    fs::write(output_path, bytes)
        .map_err(|error| format!("Failed to save the audit history CSV: {error}"))
}
