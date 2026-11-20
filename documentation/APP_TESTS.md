# Testing your apps (Build → Tests)

Tests check that an app still behaves as intended after you change it. Each test says what someone enters and what should happen. AppForge then runs it through the app's real rules on the **draft** design:

- field validation, mandatory fields and defaults
- formulas
- workflows, scripts and approvals

Everything a test does is **undone straight away**. No records are kept, and no history, run log, approval or audit entry remains. No email, webhook, SMS, push notification, connector call, payment link or AI call goes out. Those are listed as *would send*.

## Writing a test

1. **+ New test**: choose the form and whether someone *adds* a record or *changes* one. For a change, also fill in the record as it was before.
2. Type the values someone would enter. Fields you leave empty get their defaults.
3. **▶ Try it** shows what happened:
   - saved or refused (with the error)
   - the values after saving
   - messages
   - which workflows ran
   - new records in other forms
   - what would have been sent
4. **Use these results as expectations** turns that into checks. Remove the ones that don't matter, or edit them, then **Save test**.

### What a test can check

- **Outcome:** the record is saved, or it is refused with an error that mentions some text.
- **Field values:** is, is not, >, <, ≥, ≤, contains, doesn't contain, is empty, is not empty.
- **Messages:** a message mentions some text.
- **Workflows:** named workflows must run without errors.
- **Other records and sending:** how many records are created in other forms, and how many emails, webhooks or connector actions would be sent.

## Running tests

- **▶ Run all tests**, or **Run** on one test. Failures say exactly what differed, for example: `Status: expected = Packed, got New`.
- **Before publishing:** tick *Tests must pass before publishing to production*. Publishing to production (Build → Publishing) is then refused while any test fails. Staging is still allowed.
- **From a CI job or script**, with a developer's API key (My account → API key):

  ```bash
  curl -s -X POST -H "Authorization: Bearer $APPFORGE_KEY" -H "Content-Type: application/json" -d "{}" "https://<your AppForge>/api/apps/<app id>/tests/run?format=junit" > appforge-tests.xml
  ```

  Without `?format=junit` you get JSON: `{ran, passed, failed, results:[{name, ok, failures, …}]}`. Send `{"ids":[…]}` to run only some tests.

Only admins and developers can run tests. Runs are rate-limited and recorded in the audit log (`app.tests`).

## Limits

- Tests run as the person running them, with full builder access. They don't test role permissions; `tests/permissions.test.js` covers those for AppForge itself.
- Scheduled workflows and after-save scripts are not run (after-save scripts are listed under *would send*).
- File, image, signature and subform fields can't be filled in from the test editor.
