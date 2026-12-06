import React, { useEffect, useRef } from 'react';
import './App.css';
import { auctionMarkup } from './auctionMarkup';
import { initAuctionApp } from './auctionApp';

/**
 * The BIDWAR UI is a pixel-for-pixel port of the original ipl-auction client.
 *
 * The original DOM is rendered verbatim (so every original class name and the
 * complete original stylesheet apply unchanged), then the original controller
 * is attached once after mount. React owns the initial render; the controller
 * owns the live auction state exactly like the previous vanilla app.
 */
const App: React.FC = () => {
  const rootRef = useRef<HTMLDivElement>(null);
  const bootedRef = useRef(false);

  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    initAuctionApp();
  }, []);

  return (
    <div
      ref={rootRef}
      className="bidwar-app"
      dangerouslySetInnerHTML={{ __html: auctionMarkup }}
    />
  );
};

export default App;
