import { useEffect } from 'react';
import { useDarkRoomActive } from '../stores/cinemaStore';

/**
 * Mirrors dark room onto `<html data-dark-room>`, which the `.dark-room-recede`
 * rules in globals.css key off. On the root element so it reaches everything
 * that recedes (sidebars, member list, the voice chat panel, the members
 * strip) and the fullscreen voice container alike. Mounted once, in AppLayout.
 */
export function useDarkRoomDocumentFlag(): void {
  const active = useDarkRoomActive();
  useEffect(() => {
    const root = document.documentElement;
    if (active) root.dataset.darkRoom = '';
    else delete root.dataset.darkRoom;
    return () => {
      delete root.dataset.darkRoom;
    };
  }, [active]);
}
