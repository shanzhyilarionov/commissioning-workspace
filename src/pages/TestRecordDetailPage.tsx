import {
  useEffect,
  useMemo,
  useState,
} from "react";

import DelayedLoading from "../components/DelayedLoading";
import ActionMenu from "../components/ActionMenu";
import DeleteConfirmationModal from "../components/DeleteConfirmationModal";
import FixedHeaderTable from "../components/FixedHeaderTable";
import ListToolbar from "../components/ListToolbar";
import TablePage from "../components/TablePage";
import ReopenTestRecordModal from "../components/ReopenTestRecordModal";
import TestItemModal from "../components/TestItemModal";
import TestRecordCompletionModal from "../components/TestRecordCompletionModal";
import { createIssueFromFailedTestItem } from "../repositories/commissioningWorkflowRepository";
import { getReportingIdentity } from "../repositories/workspaceSettingsRepository";
import {
  completeTestRecord,
  createTestItem,
  deleteTestItem,
  getTestRecordById,
  listTestRecordRevisions,
  listTestItems,
  reopenTestRecord,
  updateTestItem,
} from "../repositories/testRecordRepository";
import { issueStatusLabels } from "../types/issue";
import {
  testItemResultLabels,
  testRecordStatusLabels,
  testRecordTypeLabels,
  type TestItem,
  type TestItemInput,
  type TestItemResult,
  type TestRecord,
  type TestRecordCompletionInput,
  type TestRecordReopenInput,
  type TestRecordRevision,
} from "../types/testRecord";
import FilterSelect from "../components/FilterSelect";
import { formatDate, formatDateTime } from "../services/format";
import { getErrorMessage } from "../services/errors";

interface TestRecordDetailPageProps {
  testRecord: TestRecord;
  onBack: () => void;
  onRecordUpdated: (
    testRecord: TestRecord,
  ) => void;
}

type TestItemResultFilter =
  | "all"
  | TestItemResult;

function sortTestItems(
  items: TestItem[],
): TestItem[] {
  return [...items].sort((first, second) => {
    if (first.sortOrder !== second.sortOrder) {
      return first.sortOrder - second.sortOrder;
    }

    return (
      new Date(first.createdAt).getTime() -
      new Date(second.createdAt).getTime()
    );
  });
}

function TestRecordDetailPage({
  testRecord,
  onBack,
  onRecordUpdated,
}: TestRecordDetailPageProps) {
  const [currentRecord, setCurrentRecord] =
    useState<TestRecord>(testRecord);
  const [testItems, setTestItems] =
    useState<TestItem[]>([]);
  const [isLoading, setIsLoading] =
    useState(true);
  const [loadError, setLoadError] =
    useState<string | null>(null);
  const [searchQuery, setSearchQuery] =
    useState("");
  const [resultFilter, setResultFilter] =
    useState<TestItemResultFilter>("all");
  const [isTestItemModalOpen, setIsTestItemModalOpen] =
    useState(false);
  const [editingTestItem, setEditingTestItem] =
    useState<TestItem | null>(null);
  const [testItemToDelete, setTestItemToDelete] =
    useState<TestItem | null>(null);
  const [isDeletingTestItem, setIsDeletingTestItem] =
    useState(false);
  const [testItemDeleteError, setTestItemDeleteError] =
    useState<string | null>(null);
  const [openMenuTestItemId, setOpenMenuTestItemId] =
    useState<string | null>(null);
  const [creatingIssueTestItemId, setCreatingIssueTestItemId] =
    useState<string | null>(null);
  const [issueCreationError, setIssueCreationError] =
    useState<string | null>(null);
  const [isCompletionModalOpen, setIsCompletionModalOpen] =
    useState(false);
  const [isReopenModalOpen, setIsReopenModalOpen] =
    useState(false);
  const [isReopening, setIsReopening] =
    useState(false);
  const [operatorName, setOperatorName] = useState("");
  const [revisions, setRevisions] = useState<TestRecordRevision[]>([]);
  const [completionActionError, setCompletionActionError] =
    useState<string | null>(null);

  const isSignedOff = currentRecord.signedOffAt !== null;

  useEffect(() => {
    const initialRecord = testRecord;
    const testRecordId = initialRecord.id;
    let cancelled = false;

    async function loadRecordDetails() {
      setIsLoading(true);
      setLoadError(null);
      setCurrentRecord(initialRecord);
      setTestItems([]);
      setSearchQuery("");
      setResultFilter("all");
      setEditingTestItem(null);
      setIsTestItemModalOpen(false);
      setTestItemToDelete(null);
      setTestItemDeleteError(null);
      setIsDeletingTestItem(false);
      setOpenMenuTestItemId(null);
      setCreatingIssueTestItemId(null);
      setIssueCreationError(null);
      setIsCompletionModalOpen(false);
      setIsReopenModalOpen(false);
      setIsReopening(false);
      setOperatorName("");
      setRevisions([]);
      setCompletionActionError(null);

      try {
        const [storedRecord, storedItems, storedRevisions, storedIdentity] =
          await Promise.all([
            getTestRecordById(testRecordId),
            listTestItems(testRecordId),
            listTestRecordRevisions(testRecordId),
            getReportingIdentity(),
          ]);

        if (cancelled) {
          return;
        }

        setCurrentRecord(storedRecord);
        setTestItems(sortTestItems(storedItems));
        setRevisions(storedRevisions);
        setOperatorName(storedIdentity.operatorName);
        onRecordUpdated(storedRecord);
      } catch (error) {
        if (!cancelled) {
          setLoadError(
            getErrorMessage(error, "Failed to load checklist items."),
          );
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadRecordDetails();

    return () => {
      cancelled = true;
    };
  }, [testRecord.id]);

  useEffect(() => {
    function handleDocumentKeyDown(
      event: KeyboardEvent,
    ) {
      if (event.key !== "Escape") {
        return;
      }

      if (openMenuTestItemId) {
        setOpenMenuTestItemId(null);
        return;
      }

      if (
        isTestItemModalOpen ||
        isCompletionModalOpen ||
        isReopenModalOpen ||
        testItemToDelete ||
        isDeletingTestItem ||
        creatingIssueTestItemId ||
        isReopening
      ) {
        return;
      }

      onBack();
    }

    document.addEventListener(
      "keydown",
      handleDocumentKeyDown,
    );

    return () => {
      document.removeEventListener(
        "keydown",
        handleDocumentKeyDown,
      );
    };
  }, [
    creatingIssueTestItemId,
    isCompletionModalOpen,
    isDeletingTestItem,
    isReopening,
    isReopenModalOpen,
    isTestItemModalOpen,
    onBack,
    openMenuTestItemId,
    testItemToDelete,
  ]);

  const filteredTestItems = useMemo(() => {
    const normalizedQuery = searchQuery
      .trim()
      .toLowerCase();

    return testItems.filter((testItem) => {
      const matchesResult =
        resultFilter === "all" ||
        testItem.result === resultFilter;
      const searchableText = [
        testItem.description,
        testItem.acceptanceCriteria,
        testItem.notes,
        testItemResultLabels[testItem.result],
        testItem.linkedIssueStatus
          ? issueStatusLabels[testItem.linkedIssueStatus]
          : "",
      ]
        .join(" ")
        .toLowerCase();
      const matchesSearch =
        normalizedQuery.length === 0 ||
        searchableText.includes(normalizedQuery);

      return matchesResult && matchesSearch;
    });
  }, [resultFilter, searchQuery, testItems]);

  const nextSortOrder = useMemo(() => {
    if (testItems.length === 0) {
      return 0;
    }

    return (
      Math.max(
        ...testItems.map((testItem) => testItem.sortOrder),
      ) + 1
    );
  }, [testItems]);

  async function refreshRecordAndItems() {
    const [refreshedRecord, refreshedItems, refreshedRevisions] =
      await Promise.all([
        getTestRecordById(currentRecord.id),
        listTestItems(currentRecord.id),
        listTestRecordRevisions(currentRecord.id),
      ]);

    setCurrentRecord(refreshedRecord);
    setTestItems(sortTestItems(refreshedItems));
    setRevisions(refreshedRevisions);
    onRecordUpdated(refreshedRecord);
  }

  function handleAddTestItem() {
    if (isSignedOff) {
      return;
    }

    setOpenMenuTestItemId(null);
    setIssueCreationError(null);
    setCompletionActionError(null);
    setEditingTestItem(null);
    setIsTestItemModalOpen(true);
  }

  function handleEditTestItem(testItem: TestItem) {
    if (isSignedOff) {
      return;
    }

    setOpenMenuTestItemId(null);
    setIssueCreationError(null);
    setCompletionActionError(null);
    setEditingTestItem(testItem);
    setIsTestItemModalOpen(true);
  }

  function handleCloseTestItemModal() {
    setIsTestItemModalOpen(false);
    setEditingTestItem(null);
  }

  async function handleSaveTestItem(
    input: TestItemInput,
  ): Promise<void> {
    if (isSignedOff) {
      throw new Error(
        "Reopen this record before changing its items.",
      );
    }

    if (editingTestItem) {
      await updateTestItem(editingTestItem.id, input);
    } else {
      await createTestItem(currentRecord.id, input);
    }

    await refreshRecordAndItems();
    handleCloseTestItemModal();
  }

  async function handleCreateIssue(testItem: TestItem) {
    if (
      isSignedOff ||
      creatingIssueTestItemId !== null
    ) {
      return;
    }

    setOpenMenuTestItemId(null);
    setIssueCreationError(null);
    setCompletionActionError(null);
    setCreatingIssueTestItemId(testItem.id);

    try {
      await createIssueFromFailedTestItem(testItem.id);
      await refreshRecordAndItems();
    } catch (error) {
      setIssueCreationError(
        getErrorMessage(error, "Failed to create an issue from this test item."),
      );
    } finally {
      setCreatingIssueTestItemId(null);
    }
  }

  function handleRequestDeleteTestItem(
    testItem: TestItem,
  ) {
    if (isSignedOff) {
      return;
    }

    setOpenMenuTestItemId(null);
    setIssueCreationError(null);
    setCompletionActionError(null);
    setTestItemDeleteError(null);
    setTestItemToDelete(testItem);
  }

  function handleCloseDeleteTestItem() {
    if (isDeletingTestItem) {
      return;
    }

    setTestItemToDelete(null);
    setTestItemDeleteError(null);
  }

  async function handleConfirmDeleteTestItem() {
    if (!testItemToDelete || isSignedOff) {
      return;
    }

    const deletingItem = testItemToDelete;
    setIsDeletingTestItem(true);
    setTestItemDeleteError(null);

    try {
      await deleteTestItem(deletingItem.id);
      await refreshRecordAndItems();
      setTestItemToDelete(null);
    } catch (error) {
      setTestItemDeleteError(
        getErrorMessage(error, "Failed to delete the checklist item."),
      );
    } finally {
      setIsDeletingTestItem(false);
    }
  }

  async function handleCompleteRecord(
    input: TestRecordCompletionInput,
  ): Promise<void> {
    setCompletionActionError(null);
    const completedRecord = await completeTestRecord(
      currentRecord.id,
      input,
    );

    setCurrentRecord(completedRecord);
    onRecordUpdated(completedRecord);
    setIsCompletionModalOpen(false);
  }

  async function handleReopenRecord(
    input: TestRecordReopenInput,
  ): Promise<void> {
    if (!isSignedOff || isReopening) {
      return;
    }

    setIsReopening(true);
    setCompletionActionError(null);

    try {
      const reopenedRecord = await reopenTestRecord(
        currentRecord.id,
        input,
      );
      setCurrentRecord(reopenedRecord);
      setOperatorName(input.reopenedBy.trim());
      setRevisions(
        await listTestRecordRevisions(currentRecord.id),
      );
      onRecordUpdated(reopenedRecord);
      setIsReopenModalOpen(false);
    } catch (error) {
      setCompletionActionError(
        getErrorMessage(error, "Failed to reopen this record."),
      );
      throw error;
    } finally {
      setIsReopening(false);
    }
  }

  return (
    <>
      <TablePage className="test-record-detail-page">
        <div className="projects-header test-record-page-header">
          <div className="test-record-page-heading">
            <button
              className="back-navigation-button"
              type="button"
              onClick={onBack}
            >
              <span aria-hidden="true">←</span>
              Back to Checklists &amp; Tests
            </button>

            <h3>{currentRecord.title}</h3>

            <p>
              {testRecordTypeLabels[currentRecord.recordType]}
              {" · "}
              {currentRecord.assetTag ? (
                <>
                  <strong>{currentRecord.assetTag}</strong>
                  {currentRecord.assetName
                    ? ` - ${currentRecord.assetName}`
                    : ""}
                </>
              ) : (
                "No linked asset"
              )}
            </p>

            {currentRecord.description && (
              <p className="test-record-page-description">
                {currentRecord.description}
              </p>
            )}
          </div>

          <div className="test-record-page-summary">
            <div className="test-record-page-summary-item">
              <span>Progress</span>
              <strong>
                {currentRecord.completedItemCount} of{" "}
                {currentRecord.totalItemCount}
              </strong>
            </div>

            <div className="test-record-page-summary-item">
              <span>Failed</span>
              <strong>{currentRecord.failedItemCount}</strong>
            </div>

            <div className="test-record-page-summary-item">
              <span>Status</span>
              <strong
                className={`test-record-status-text ${currentRecord.status}`}
              >
                {testRecordStatusLabels[currentRecord.status]}
              </strong>
            </div>
          </div>
        </div>

        {completionActionError && (
          <p
            className="projects-action-error"
            role="alert"
          >
            {completionActionError}
          </p>
        )}

        {isSignedOff && (
          <section className="test-record-signoff-panel">
            <div>
              <span>Executed by</span>
              <strong>{currentRecord.executedBy || "-"}</strong>
            </div>
            <div>
              <span>Witnessed by</span>
              <strong>{currentRecord.witnessedBy || "-"}</strong>
            </div>
            <div>
              <span>Execution date</span>
              <strong>
                {formatDate(currentRecord.executionDate)}
              </strong>
            </div>
            <div>
              <span>Signed off by</span>
              <strong>{currentRecord.signedOffBy}</strong>
            </div>
            <div>
              <span>Signed at</span>
              <strong>
                {formatDateTime(currentRecord.signedOffAt)}
              </strong>
            </div>
            {currentRecord.completionNotes && (
              <div className="test-record-signoff-notes">
                <span>Completion notes</span>
                <strong>{currentRecord.completionNotes}</strong>
              </div>
            )}
          </section>
        )}

        {revisions.length > 0 && (
          <section className="test-record-revision-panel">
            <div className="test-record-revision-heading">
              <div>
                <h4>Revision history</h4>
              </div>
              <span>{revisions.length}</span>
            </div>
            <div className="test-record-revision-list">
              {revisions.map((revision) => (
                <div
                  className="test-record-revision-item"
                  key={revision.id}
                >
                  <div>
                    <strong>Revision {revision.revisionNumber}</strong>
                    <span>
                      Signed by {revision.signedOffBy || "Unknown"}
                      {" · "}
                      {formatDateTime(revision.signedOffAt)}
                    </span>
                  </div>
                  <div>
                    <span>Reopened by {revision.reopenedBy}</span>
                    <strong>{revision.reopenReason}</strong>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {isSignedOff && (
          <p className="test-record-read-only-notice">
            This signed record is read-only. Reopen it to
            change items or create additional issues.
          </p>
        )}

        {issueCreationError && (
          <p
            className="projects-action-error"
            role="alert"
          >
            {issueCreationError}
          </p>
        )}

        <ListToolbar filterCount={1}>
          <input
            className="asset-search-input"
            type="search"
            value={searchQuery}
            placeholder="Search item, criteria, notes, or issue status"
            aria-label="Search checklist items"
            onChange={(event) =>
              setSearchQuery(event.target.value)
            }
          />

          <FilterSelect
            className="asset-status-filter"
            value={resultFilter}
            aria-label="Filter items by result"
            onChange={(event) =>
              setResultFilter(
                event.target.value as TestItemResultFilter,
              )
            }
          >
            <option value="all">All results</option>
            <option value="pending">Pending</option>
            <option value="pass">Pass</option>
            <option value="fail">Fail</option>
            <option value="not_applicable">N/A</option>
          </FilterSelect>

          <div className="test-record-toolbar-actions">
            <button
              className="primary-button toolbar-primary-button"
              type="button"
              disabled={isLoading || isSignedOff}
              title={
                isSignedOff
                  ? "Reopen the record before adding items."
                  : undefined
              }
              onClick={handleAddTestItem}
            >
              Add item
            </button>

            {isSignedOff ? (
              <button
                className="secondary-button toolbar-primary-button"
                type="button"
                disabled={isReopening}
                onClick={() => {
                  setCompletionActionError(null);
                  setIsReopenModalOpen(true);
                }}
              >
                Reopen
              </button>
            ) : (
              <button
                className="complete-button toolbar-primary-button"
                type="button"
                disabled={isLoading}
                onClick={() => {
                  setCompletionActionError(null);
                  setIsCompletionModalOpen(true);
                }}
              >
                Complete record
              </button>
            )}
          </div>

          <span className="asset-result-count">
            {filteredTestItems.length} of {testItems.length}
          </span>
        </ListToolbar>

        {isLoading ? (
          <DelayedLoading>
            <div className="empty-state test-record-detail-state">
              <h3>Loading items</h3>
            </div>
          </DelayedLoading>
        ) : loadError ? (
          <div className="empty-state test-record-detail-state">
            <h3>Unable to load items</h3>
            <p>{loadError}</p>
          </div>
        ) : testItems.length === 0 ? (
          <div className="empty-state test-record-detail-state">
            <h3>No items yet</h3>
          </div>
        ) : filteredTestItems.length === 0 ? (
          <div className="empty-state compact test-record-detail-state">
            <h3>No matching items</h3>
          </div>
        ) : (
          <FixedHeaderTable
            className="projects-table issues-table test-record-items-table"
            wrapperClassName="issues-table-wrapper test-record-items-table-wrapper"
            ariaLabel="Checklist and test items"
            header={
              <tr>
                <th>Item</th>
                <th>Acceptance criteria</th>
                <th>Result</th>
                <th>Notes</th>
                <th aria-label="Item actions" />
              </tr>
            }
            body={
              <>
                {filteredTestItems.map((testItem) => {
                  const itemNumber =
                    testItems.findIndex(
                      (current) => current.id === testItem.id,
                    ) + 1;
                  const isCreatingIssue =
                    creatingIssueTestItemId === testItem.id;
                  const issueActionLabel = testItem.linkedIssueStatus
                    ? "Issue linked"
                    : isCreatingIssue
                      ? "Creating..."
                      : "Create issue";
                  const canCreateIssue =
                    !testItem.linkedIssueStatus && testItem.result === "fail";
                  const hasIssueAction =
                    Boolean(testItem.linkedIssueStatus) || canCreateIssue;

                  return (
                    <tr
                      key={testItem.id}
                      data-navigation-id={testItem.id}
                    >
                      <td>
                        <div className="test-item-description">
                          <span className="test-item-number">
                            {itemNumber}
                          </span>
                          <strong>{testItem.description}</strong>
                        </div>
                      </td>

                      <td>
                        {testItem.acceptanceCriteria || "-"}
                      </td>

                      <td>
                        <span
                          className={`test-item-result ${testItem.result}`}
                        >
                          {testItemResultLabels[testItem.result]}
                        </span>
                      </td>

                      <td>{testItem.notes || "-"}</td>

                      <td className="table-action-cell">
                        <div className="project-row-actions">
                          {/* Rendered on every row, invisible when there is
                              no issue action, so Edit and More actions stay
                              in the same place on every row. */}
                          <button
                            className={`row-action-button test-item-issue-action${hasIssueAction ? "" : " is-placeholder"}`}
                            type="button"
                            aria-hidden={hasIssueAction ? undefined : true}
                            tabIndex={hasIssueAction ? undefined : -1}
                            disabled={
                              !canCreateIssue ||
                              isSignedOff ||
                              creatingIssueTestItemId !== null
                            }
                            title={
                              testItem.linkedIssueStatus
                                ? `Linked issue status: ${issueStatusLabels[testItem.linkedIssueStatus]}`
                                : undefined
                            }
                            onClick={() => {
                              void handleCreateIssue(testItem);
                            }}
                          >
                            {/* All labels share one grid cell, so the button
                                is as wide as the longest label in every
                                state. */}
                            <span className="test-item-issue-labels">
                              {[
                                "Create issue",
                                "Creating...",
                                "Issue linked",
                              ].map((label) => (
                                <span
                                  key={label}
                                  className={
                                    label === issueActionLabel
                                      ? undefined
                                      : "is-sizing-only"
                                  }
                                >
                                  {label}
                                </span>
                              ))}
                            </span>
                          </button>

                          <button
                            className="row-action-button"
                            type="button"
                            disabled={isSignedOff}
                            onClick={() =>
                              handleEditTestItem(testItem)
                            }
                          >
                            Edit
                          </button>

                          <ActionMenu
                            ariaLabel={`More actions for ${testItem.description}`}
                            disabled={isSignedOff}
                            isOpen={openMenuTestItemId === testItem.id}
                            onOpenChange={(isOpen) =>
                              setOpenMenuTestItemId(
                                isOpen ? testItem.id : null,
                              )
                            }
                          >
                            <button
                              className="project-menu-item danger"
                              type="button"
                              role="menuitem"
                              onClick={() =>
                                handleRequestDeleteTestItem(testItem)
                              }
                            >
                              Delete item
                            </button>
                          </ActionMenu>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </>
            }
          />
        )}
      </TablePage>

      <TestItemModal
        isOpen={isTestItemModalOpen}
        testItem={editingTestItem}
        nextSortOrder={nextSortOrder}
        onClose={handleCloseTestItemModal}
        onSave={handleSaveTestItem}
      />

      <TestRecordCompletionModal
        isOpen={isCompletionModalOpen}
        testRecord={currentRecord}
        onClose={() => setIsCompletionModalOpen(false)}
        onComplete={handleCompleteRecord}
      />

      <ReopenTestRecordModal
        isOpen={isReopenModalOpen}
        recordTitle={currentRecord.title}
        defaultOperator={operatorName}
        onClose={() => {
          if (!isReopening) {
            setIsReopenModalOpen(false);
          }
        }}
        onReopen={handleReopenRecord}
      />

      <DeleteConfirmationModal
        isOpen={testItemToDelete !== null}
        title="Delete checklist item"
        message={
          testItemToDelete ? (
            <>
              Delete <strong>{testItemToDelete.description}</strong>?
              This action cannot be undone. A linked Issue will
              remain in the Issues page.
            </>
          ) : null
        }
        confirmLabel="Delete item"
        submittingLabel="Deleting item..."
        isSubmitting={isDeletingTestItem}
        error={testItemDeleteError}
        onClose={handleCloseDeleteTestItem}
        onConfirm={() => {
          void handleConfirmDeleteTestItem();
        }}
      />
    </>
  );
}

export default TestRecordDetailPage;
