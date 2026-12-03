mod archive;
mod backup;
mod database;
mod documents;
mod exports;
mod migrations;
mod project_deletion;
mod project_transfer;
mod storage;
mod transactions;

#[cfg(test)]
mod test_support;

#[cfg(test)]
mod migration_reliability_tests;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations(migrations::DATABASE_URL, migrations::migrations())
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            exports::save_report_pdf,
            exports::save_audit_history_csv,
            documents::import_project_document,
            documents::open_project_document,
            documents::delete_project_document_file,
            project_deletion::delete_project,
            project_transfer::create_project_package,
            project_transfer::inspect_project_package,
            project_transfer::import_project_package,
            backup::clear_workspace,
            backup::create_workspace_backup,
            backup::get_automatic_workspace_backup_status,
            backup::inspect_workspace_backup,
            backup::restore_workspace_backup,
            backup::run_automatic_workspace_backup,
            backup::open_workspace_backup_directory,
            transactions::execute_transaction
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
