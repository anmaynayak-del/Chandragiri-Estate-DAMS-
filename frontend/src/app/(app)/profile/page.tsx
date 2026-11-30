'use client';

import React, { useState, useEffect } from 'react';
import { useAuth } from '../../../context/AuthContext';
import { useToast } from '../../../context/ToastContext';
import { useTheme, Theme } from '../../../context/ThemeContext';
import { enableNotifications } from '../../../lib/notifications';
import { readPersonalProfile, savePersonalProfile } from '../../../lib/profileStorage';

export default function ProfilePage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const { theme, setTheme } = useTheme();

  const [fullName, setFullName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');

  // Bank Transfer Details
  const [bankName, setBankName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [ifscCode, setIfscCode] = useState('');
  useEffect(() => {
    if (user?.id) {
      const saved = readPersonalProfile(user.id, localStorage);
      setFullName(saved.fullName || user.username);
      setPhoneNumber(saved.phoneNumber);
      setBankName(saved.bankName);
      setAccountNumber(saved.accountNumber);
      setIfscCode(saved.ifscCode);
    }
  }, [user?.id, user?.username]);

  const handleSaveChanges = (e: React.FormEvent) => {
    e.preventDefault();
    if (!user?.id) return;
    try {
      savePersonalProfile(user.id, { fullName, phoneNumber, bankName, accountNumber, ifscCode }, localStorage);
      localStorage.setItem('chandragiri_theme', theme);
      showToast('Profile and preferences saved on this device');
    } catch { showToast('This browser could not save your profile. Check browser storage settings.', true); }
  };

  const handleEnableNotifications = async () => {
    try { await enableNotifications(); showToast('Notifications enabled for this device'); }
    catch (error) { showToast(error instanceof Error ? error.message : 'Could not enable notifications', true); }
  };

  return (
    <div className="space-y-6">
      {/* 1. Header (Responsive for all devices) */}
      <div className="pb-2">
        <h1 className="text-2xl sm:text-3xl lg:text-[2.8rem] font-extrabold text-[#242817] tracking-[-0.04em] leading-tight mb-1 sm:mb-1.5">
          My Profile
        </h1>
        <p className="text-sm sm:text-[1.1rem] text-[#6B7057] font-medium">
          Manage your profile and bank information on this device.
        </p>
      </div>

      {/* 2. Main Profile Form Card */}
      <div className="bg-[#FFFDF2] border border-[#D9D9B8] rounded-2xl p-5 sm:p-7 max-w-[480px] w-full shadow-xs">
        <form onSubmit={handleSaveChanges} className="space-y-5">
          {/* FULL NAME */}
          <div>
            <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-2">
              FULL NAME
            </label>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Enter your full name"
              className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm font-semibold text-[#242817] outline-none focus:border-[#596B2F]"
            />
          </div>

          {/* PHONE NUMBER */}
          <div>
            <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-2">
              PHONE NUMBER
            </label>
            <input
              type="text"
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(e.target.value)}
              placeholder="Enter your phone number"
              className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm font-semibold text-[#242817] outline-none focus:border-[#596B2F]"
            />
          </div>

          {/* SELECT THEME */}
          <div>
            <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-2">
              SELECT THEME
            </label>
            <select
              value={theme}
              onChange={(e) => setTheme(e.target.value as Theme)}
              className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm font-semibold text-[#242817] outline-none focus:border-[#596B2F]"
            >
              <option value="olive-cream">Olive Cream</option><option value="light">Light</option><option value="dark">Dark</option>
            </select>
          </div>

          {/* PUSH NOTIFICATIONS */}
          <div className="pt-4 border-t border-dashed border-[#D9D9B8]">
            <p className="font-bold text-xs text-[#596B2F] uppercase tracking-wider mb-1.5">
              PUSH NOTIFICATIONS
            </p>
            <p className="text-xs text-[#6B7057] mb-3 leading-relaxed">
              Receive important updates and reminders directly on this device.
            </p>
            <button
              type="button"
              onClick={handleEnableNotifications}
              className="w-full py-2.5 px-4 rounded-xl bg-[#FFFDF2] border border-[#D9D9B8] text-[#242817] hover:bg-[#EFEFD8] font-bold text-xs transition-colors cursor-pointer"
            >
              Enable Notifications
            </button>
          </div>

          {/* BANK TRANSFER DETAILS */}
          <div className="pt-4 border-t border-dashed border-[#D9D9B8] space-y-4">
            <p className="font-bold text-xs text-[#596B2F] uppercase tracking-wider">
              BANK TRANSFER DETAILS
            </p>

            <div>
              <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
                BANK NAME
              </label>
              <input
                type="text"
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                placeholder="e.g., HDFC Bank"
                className="w-full px-4 py-2.5 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
                ACCOUNT NUMBER
              </label>
              <input
                type="text"
                value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value)}
                placeholder="Enter Account Number"
                className="w-full px-4 py-2.5 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
                IFSC CODE
              </label>
              <input
                type="text"
                value={ifscCode}
                onChange={(e) => setIfscCode(e.target.value)}
                placeholder="Enter IFSC Code"
                className="w-full px-4 py-2.5 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
              />
            </div>
          </div>

          {/* Save Button */}
          <div className="pt-2">
            <button
              type="submit"
              className="w-full py-3.5 px-6 rounded-full bg-[#596B2F] hover:bg-[#465624] text-white font-bold text-sm shadow-xs transition-all cursor-pointer"
            >
              Save Changes
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
