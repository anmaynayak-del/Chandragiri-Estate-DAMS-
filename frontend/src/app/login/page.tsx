'use client';

import React, { useState } from 'react';
import Image from 'next/image';
import { useAuth } from '../../context/AuthContext';

export default function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const { login } = useAuth();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) { setError('Please enter both username and password.'); return; }
    setError('');
    setSubmitting(true);
    try { await login(username.trim(), password); }
    catch (err) { setError((err instanceof Error && err.message) || 'Incorrect username or password. Please try again.'); }
    finally { setSubmitting(false); }
  };

  return (
    <div className="login-wrap">
      <style jsx>{`
        .login-wrap {
          min-height: 100vh; display: flex; align-items: center; justify-content: center;
          background: #f0f4f0; padding: 20px;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          box-sizing: border-box;
        }
        .login-card {
          background: #ffffff; border: 1px solid #d0d8d0; border-radius: 20px;
          padding: 48px; width: 100%; max-width: 420px; text-align: center;
          box-shadow: 0 20px 60px rgba(0, 0, 0, 0.08); box-sizing: border-box;
        }
        .logo-wrap { display: flex; justify-content: center; margin-bottom: 24px; }
        .login-logo {
          width: 120px; height: 120px; border-radius: 20px;
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12); object-fit: cover; display: block;
        }
        .login-title {
          color: #111111; font-size: 1.75rem; font-weight: 900; margin: 0 0 8px 0;
          letter-spacing: -0.04em; line-height: 1.2;
        }
        .login-subtitle {
          color: #666666; margin: 0 0 32px 0; font-size: 0.95rem;
          font-weight: 500; line-height: 1.4;
        }
        .form-group { margin-bottom: 20px; text-align: left; }
        .form-group.last { margin-bottom: 24px; }
        .form-label {
          display: block; color: #666666; font-size: 0.75rem; font-weight: 700;
          margin-bottom: 8px; text-transform: uppercase; letter-spacing: 0.1em; text-align: left;
        }
        .form-input {
          width: 100%; padding: 14px 18px; background: #f8faf8;
          border: 1.5px solid #c8d0c8; border-radius: 10px; color: #111111;
          font-size: 1rem; font-family: inherit; outline: none;
          transition: all 0.2s ease; box-sizing: border-box;
        }
        .form-input:focus {
          border-color: #286140; background: #ffffff;
          box-shadow: 0 0 0 4px rgba(40, 97, 64, 0.15);
        }
        .pw-wrap { position: relative; width: 100%; }
        .pw-input { padding-right: 60px; }
        .pw-toggle {
          position: absolute; right: 14px; top: 50%; transform: translateY(-50%);
          background: none; border: none; font-size: 0.85rem; font-weight: 600;
          cursor: pointer; color: #666666; padding: 4px 8px; outline: none;
        }
        .pw-toggle:hover { color: #111111; }
        .login-error {
          color: #dc3545; font-size: 0.88rem; font-weight: 600;
          margin-bottom: 12px; text-align: left;
        }
        .sign-in-btn {
          width: 100%; padding: 16px; margin-top: 12px; background: #286140;
          border: none; border-radius: 14px; color: white; font-size: 1.05rem;
          font-weight: 700; cursor: pointer; font-family: inherit;
          box-shadow: 0 10px 25px -3px rgba(40, 97, 64, 0.35);
          transition: all 0.25s ease; display: flex; align-items: center;
          justify-content: center; gap: 8px;
        }
        .sign-in-btn:hover {
          background: #1e4e33; transform: translateY(-1px);
          box-shadow: 0 12px 28px -3px rgba(40, 97, 64, 0.45);
        }
        .sign-in-btn:disabled { opacity: 0.65; cursor: not-allowed; transform: none; }
      `}</style>
      <div className="login-card">
        <div className="logo-wrap"><Image src="/icon-honey.png" alt="Chandragiri Estate Logo" width={120} height={120} priority className="login-logo" /></div>
        <h1 className="login-title">Chandragiri Estate</h1>
        <p className="login-subtitle">Sign in to manage your estate</p>
        {error && <div className="login-error">{error}</div>}
        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-label" htmlFor="login-username">Username</label>
            <input id="login-username" type="text" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username" disabled={submitting} autoComplete="username" className="form-input" required />
          </div>
          <div className="form-group last">
            <label className="form-label" htmlFor="login-password">Password</label>
            <div className="pw-wrap">
              <input id="login-password" type={showPassword ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" disabled={submitting} autoComplete="current-password" className="form-input pw-input" required />
              <button type="button" className="pw-toggle" onClick={() => setShowPassword(!showPassword)} tabIndex={-1}>{showPassword ? 'Hide' : 'Show'}</button>
            </div>
          </div>
          <button type="submit" disabled={submitting} className="sign-in-btn"><span>{submitting ? 'Signing In...' : 'Sign In'}</span><span>-&gt;</span></button>
        </form>
      </div>
    </div>
  );
}
