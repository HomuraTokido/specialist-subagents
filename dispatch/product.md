# Using product

Use `product` on demand to turn one user journey into acceptance cases. It can also question a proposed requirement when asked. The caller decides which cases to adopt. Other tasks can proceed without Product.

## What to send

- Name the user, their goal, where they start and what counts as success.
- Provide the material they can see at each step. Paste it into the task or name the relevant screenshots, help text, documentation or captured output under `cwd`. For an independent first impression, use a fresh seat or a directory containing only those materials.
- Ask for observable pass criteria and any missing evidence. Product reads material only. Use `tester` to execute accepted cases.

## Example

Call `seat_start` with this self-contained brief.

```json
{
  "role": "product",
  "task": "A first-time user wants to find their exported CSV. They click Export and see 'Done'. That is the only evidence available. Write an acceptance case for finding the file and identify what still needs verification."
}
```

A useful case checks whether the user can locate and open the exported file from the information shown. The message alone confirms neither the location nor the contents. Retrieve the report with `task_result` using the returned run ID.
