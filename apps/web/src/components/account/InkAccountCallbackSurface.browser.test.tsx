import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { InkAccountCallbackSurface } from "./InkAccountCallbackSurface";

it("keeps the sign-in title close to the wordmark on the compact card", async () => {
  await using screen = await render(<InkAccountCallbackSurface />);
  const heading = screen.getByRole("heading", { level: 1 }).element();
  expect(getComputedStyle(heading).marginTop).toBe("16px");
});
