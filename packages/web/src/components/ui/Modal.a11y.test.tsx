import React, { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Modal } from './Modal';
import { ConfirmDialog } from './ConfirmDialog';

afterEach(() => {
  cleanup();
});

describe('Modal accessibility', () => {
  it('sets dialog ARIA attributes, traps Tab/Shift+Tab focus, and restores focus on close', () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            Open Modal
          </button>
          <Modal isOpen={open} onClose={() => setOpen(false)} title="Profile Settings">
            <input aria-label="Display name" />
            <button type="button">Save</button>
          </Modal>
        </div>
      );
    }

    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Open Modal' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Profile Settings' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const heading = screen.getByRole('heading', { name: 'Profile Settings' });
    expect(dialog.getAttribute('aria-labelledby')).toBe(heading.id);

    const closeBtn = screen.getByRole('button', { name: /Close/i });
    const saveBtn = screen.getByRole('button', { name: 'Save' });

    // Tabbing from the last focusable wraps to the first focusable inside the modal.
    saveBtn.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    // Shift+Tab from the first focusable wraps to the last focusable inside the modal.
    closeBtn.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(saveBtn);

    // Escape closes the modal and restores focus to the trigger.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('ConfirmDialog accessibility', () => {
  it('sets alertdialog ARIA attributes, explicit button types, traps focus, and restores focus on close', () => {
    const onConfirm = vi.fn();

    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            Delete Item
          </button>
          <ConfirmDialog
            isOpen={open}
            onClose={() => setOpen(false)}
            onConfirm={onConfirm}
            title="Delete this channel?"
            description="This action cannot be undone."
            cancelLabel="Keep"
            confirmLabel="Delete"
          />
        </div>
      );
    }

    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Delete Item' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('alertdialog', { name: 'Delete this channel?' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const heading = screen.getByText('Delete this channel?');
    expect(dialog.getAttribute('aria-labelledby')).toBe(heading.id);

    const cancelBtn = screen.getByRole('button', { name: 'Keep' });
    const confirmBtn = screen.getByRole('button', { name: 'Delete' });
    expect(cancelBtn).toHaveAttribute('type', 'button');
    expect(confirmBtn).toHaveAttribute('type', 'button');

    confirmBtn.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(cancelBtn);

    cancelBtn.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(confirmBtn);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
