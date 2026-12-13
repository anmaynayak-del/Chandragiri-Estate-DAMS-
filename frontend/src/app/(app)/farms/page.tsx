'use client';

import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Edit2, Archive } from 'lucide-react';
import { useToast } from '../../../context/ToastContext';
import { api } from '../../../lib/api';
import { Farm } from '../../../types';
import Modal from '../../../components/Modal';
import { useAuth } from '../../../context/AuthContext';
import { canAddFarms } from '../../../lib/access';

export default function FarmsPage() {
  const { showToast } = useToast();
  const { isAdmin, user, refreshProfile } = useAuth();
  const [showArchived, setShowArchived] = useState(false);

  const [farms, setFarms] = useState<Farm[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(true);

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingFarm, setEditingFarm] = useState<Farm | null>(null);
  const [farmName, setFarmName] = useState('');
  const [farmLocation, setFarmLocation] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const savePending = useRef(false);

  const fetchFarms = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getFarms(isAdmin);
      setFarms(res.farms || []); setLoadError(false);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    fetchFarms();
  }, [fetchFarms]);

  const handleOpenCreateModal = () => {
    setEditingFarm(null);
    setFarmName('');
    setFarmLocation('');
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (farm: Farm) => {
    setEditingFarm(farm);
    setFarmName(farm.name);
    setFarmLocation(farm.location || '');
    setIsModalOpen(true);
  };

  const handleSaveFarm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savePending.current) return;
    if (!farmName.trim()) {
      showToast('Farm name is required', true);
      return;
    }

    savePending.current = true;
    setSubmitting(true);
    try {
      if (editingFarm) {
        await api.updateFarm(editingFarm.id, {
          name: farmName.trim(),
          location: farmLocation.trim() || null,
        });
        showToast('Farm updated successfully');
      } else {
        await api.createFarm({
          name: farmName.trim(),
          location: farmLocation.trim() || null,
        });
        showToast('Farm added successfully');
        await refreshProfile();
      }
      setIsModalOpen(false);
      fetchFarms();
    } catch (err) {
      showToast((err instanceof Error && err.message) || 'Failed to save farm', true);
    } finally {
      savePending.current = false;
      setSubmitting(false);
    }
  };

  const handleDeleteFarm = async (id: string, name: string) => {
    if (!window.confirm(`Archive '${name}'? All previous attendance and reports will be kept.`)) return;
    try {
      await api.deleteFarm(id);
      showToast(`Farm '${name}' archived; history retained`);
      fetchFarms();
    } catch (err) {
      showToast((err instanceof Error && err.message) || 'Failed to archive farm', true);
    }
  };

  const canEditFarm = (farm: Farm) => isAdmin || !Array.isArray(user?.permissions?.farm_ids) || user.permissions.farm_ids.includes(farm.id);
  const visibleFarms = farms.filter((farm) => showArchived ? Boolean(farm.archived_at) : !farm.archived_at);
  const restoreFarm = async (farm: Farm) => { try { await api.updateFarm(farm.id, { archived: false }); showToast('Farm restored'); await fetchFarms(); } catch (error) { showToast(error instanceof Error ? error.message : 'Farm could not be restored', true); } };
  return (
    <div className="space-y-6">
      {/* Header Row (Responsive for all devices) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-2">
        <div>
          <h1 className="text-2xl sm:text-3xl lg:text-[2.8rem] font-extrabold text-[#242817] tracking-[-0.04em] leading-tight mb-1 sm:mb-1.5">
            Farms & Estates
          </h1>
          <p className="text-sm sm:text-[1.1rem] text-[#6B7057] font-medium">
            Manage your agricultural locations.
          </p>
        </div>

        {canAddFarms(user) && <div>
          <button
            onClick={handleOpenCreateModal}
            className="px-5 py-2.5 sm:px-8 sm:py-3.5 rounded-full bg-[#596B2F] hover:bg-[#465624] text-white font-bold text-sm sm:text-base border-2 border-[#465624] shadow-xs transition-all cursor-pointer flex items-center gap-2 active:scale-95"
          >
            <span>+ Add Farm</span>
          </button>
        </div>}
      </div>

      {isAdmin && <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />Show archived farms</label>}
      {/* Farms List / Grid */}
      {loadError && <p role="alert" className="text-red-800">Farms could not be refreshed. <button type="button" onClick={() => void fetchFarms()} className="underline">Retry</button></p>}
      {loading && !farms.length ? (
        <div className="flex justify-center py-16">
          <div className="w-10 h-10 border-4 border-[#D9D9B8] border-t-[#596B2F] rounded-full animate-spin" />
        </div>
      ) : visibleFarms.length === 0 ? (
        <div className="py-16 text-center text-[#6B7057]">
          {showArchived ? 'No archived farms.' : 'No farms are available to your account.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {visibleFarms.map((farm) => (
            <div
              key={farm.id}
              className="bg-[#FFFDF2] border border-[#D9D9B8] rounded-2xl p-6 shadow-xs flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start justify-between gap-2 mb-2">
                  <h3 className="font-extrabold text-xl text-[#242817]">
                    {farm.name}
                  </h3>
                  {canEditFarm(farm) && (farm.archived_at ? <button type="button" onClick={() => void restoreFarm(farm)} className="rounded-full border border-[#596B2F] px-3 py-1.5 font-bold text-[#596B2F]">Restore</button> : <div className="flex items-center gap-1">
                    <button type="button" aria-label={`Edit ${farm.name}`} onClick={() => handleOpenEditModal(farm)} className="p-2 text-[#6B7057]"><Edit2 className="w-4 h-4" /></button>
                    {isAdmin && <button type="button" aria-label={`Archive ${farm.name}`} onClick={() => void handleDeleteFarm(farm.id, farm.name)} className="p-2 text-amber-700"><Archive className="w-4 h-4" /></button>}
                  </div>)}
                </div>

                {farm.location && (
                  <p className="text-sm text-[#6B7057]">{farm.location}</p>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add / Edit Farm Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => { if (!savePending.current) setIsModalOpen(false); }}
        title={editingFarm ? 'Edit Farm' : 'Add New Farm'}
      >
        <form onSubmit={handleSaveFarm} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
              Farm Name *
            </label>
            <input
              type="text"
              value={farmName}
              onChange={(e) => setFarmName(e.target.value)}
              placeholder="e.g. Munda, Phase 1"
              required
              disabled={submitting}
              className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
              Location / Section Notes
            </label>
            <input
              type="text"
              value={farmLocation}
              onChange={(e) => setFarmLocation(e.target.value)}
              placeholder="e.g. Section B"
              disabled={submitting}
              className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
            />
          </div>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-[#D9D9B8] mt-6">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              disabled={submitting}
              className="px-5 py-2.5 rounded-full bg-[#FFFDF2] border border-[#D9D9B8] text-[#242817] font-bold text-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-6 py-2.5 rounded-full bg-[#596B2F] text-white font-bold text-sm shadow-xs"
            >
              {submitting ? 'Saving...' : 'Save Farm'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
