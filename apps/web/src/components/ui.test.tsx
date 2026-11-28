import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ErrorBox, Modal, StatusPill } from "./ui";

describe("ui primitives", () => {
  it("labels field statuses with text, not colour alone", () => {
    render(<StatusPill status="conflict" />);
    expect(screen.getByText("Conflict")).toBeInTheDocument();
  });
  it("ErrorBox offers a try-again action", () => {
    const fn = vi.fn();
    render(<ErrorBox error={new Error("boom")} onRetry={fn} />);
    fireEvent.click(screen.getByText("Try again"));
    expect(fn).toHaveBeenCalled();
  });
  it("Modal closes on Escape", () => {
    const onClose = vi.fn();
    render(<Modal open title="T" onClose={onClose}><button>ok</button></Modal>);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
