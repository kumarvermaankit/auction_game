import React from 'react';
import { render } from '@testing-library/react';
import App from './App';

test('renders the BIDWAR landing view', () => {
  const { container } = render(<App />);
  expect(container.querySelector('#landingView')).toBeTruthy();
  expect(container.querySelector('.site-header')).toBeTruthy();
});
