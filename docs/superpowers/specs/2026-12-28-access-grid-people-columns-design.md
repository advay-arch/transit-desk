# Access Control Levels: one grid, people across, permissions down

**Why.** The Administrator found the grid unusable: dashes in cells that could not be edited, one block per person repeated for every function, two views (people, job-type defaults), and a save that failed with "something went wrong". Access is changed per person ("this person needs X").

**Approach chosen (A).** One screen. Columns are people; each row is one real permission (function + action, derived from the existing matrix, so no cell can be blank). Rejected: B (one person at a time, poor for bulk edits) and C (keep the layout, remove dashes only).

**Behaviour.**
- Every cell is a Y/N button. Row buttons set a permission for everyone shown. A person's column has a job-type select (a starting point: it sets every switch to that job type's defaults), "Copy access from" another person and "Reset".
- Groups collapse; two search boxes (permission, person). Nothing saves until Save; Discard clears. One failure rolls the whole save back and names the person.
- The Job-type-defaults view is removed; job-type presets stay in the data and act only as starting points.
- Unexpected save errors return a message with a reference and are logged, instead of the generic page error.

**Not changed.** Who may use it (Administrator only), the stored form (person exceptions to their job type's preset), audit entries.
