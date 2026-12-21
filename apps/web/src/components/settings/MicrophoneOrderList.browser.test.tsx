import "~/index.css";

import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { MicrophoneOrderList } from "./MicrophoneOrderList";

it("keeps microphone status and actions in the row even for an unbroken device name", async () => {
  const device = { deviceId: "usb", label: "ConferenceMicrophoneArray".repeat(6) };
  await using screen = await render(
    <div className="@container/settings-row" style={{ width: 600 }}>
      <MicrophoneOrderList
        devices={[device]}
        order={[{ kind: "device", ...device }, { kind: "default" }]}
      />
    </div>,
  );
  const row = screen.getByRole("listitem").first().element();
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  expect(
    screen.getByText(device.label).element().getBoundingClientRect().right,
  ).toBeLessThanOrEqual(screen.getByText("In use").element().getBoundingClientRect().left);
});
