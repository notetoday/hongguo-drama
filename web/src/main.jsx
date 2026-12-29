import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import AdminApp from './Admin.jsx';
import './styles.css';

const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
const RootApp = pathname === '/admin' ? AdminApp : App;

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <RootApp />
  </React.StrictMode>,
);
