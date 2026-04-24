/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from 'react';
import { MapIcon, MoreHorizontal, Edit2, RotateCcw, CheckSquare, Clock, User, Phone, Search, X, LogOut, ArrowRight, Download, Upload, Trash2, Calendar, Filter, ChevronDown, Truck, AlertCircle, RefreshCw, ChevronRight, LayoutDashboard, ClipboardList, BarChart3, FileText, Package, Activity, History, Archive, CheckCircle, FileDown, FileCheck } from 'lucide-react';

import { format, differenceInMinutes, parseISO } from 'date-fns';
import { motion, AnimatePresence } from 'motion/react';
import { PieChart, Pie, Cell, ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Legend } from 'recharts';
import * as XLSX from 'xlsx';
import { toPng } from 'html-to-image';
import { jsPDF } from 'jspdf';
import { cn, formatPlanLoad } from './lib/utils';
import { Vehicle, VehicleStatus, DailyStats } from './types';
import { db, auth } from './firebase';
import { 
  collection, 
  onSnapshot, 
  doc, 
  setDoc, 
  updateDoc, 
  deleteDoc, 
  query, 
  orderBy, 
  where,
  getDocs,
  writeBatch,
  getDoc,
  getDocFromServer
} from 'firebase/firestore';
import { signInWithPopup, GoogleAuthProvider, onAuthStateChanged, signInAnonymously, User as FirebaseUser } from 'firebase/auth';

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  }
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

type ViewMode = 'Operations' | 'Monitor' | 'Report' | 'Layout' | 'Driver';

const formatPhoneNumber = (phone: any) => {
  if (phone === undefined || phone === null || phone === '') return '--';
  let cleaned = String(phone).replace(/[\s-]/g, '').replace(/\D/g, '');
  if (cleaned.length > 0) {
    if (!cleaned.startsWith('0')) {
      cleaned = '0' + cleaned;
    }
    // Pad to 10 digits if shorter
    while (cleaned.length < 10) {
      cleaned = '0' + cleaned;
    }
  }
  return cleaned;
};

const formatVehicleNumber = (vNum: any) => {
  if (vNum === undefined || vNum === null || vNum === '') return '--';
  return String(vNum).replace(/[\s-]/g, '').toUpperCase();
};

const formatTatDisplay = (tat: string | null) => {
  if (!tat) return tat;
  if (tat.includes('d')) return tat;
  const match = tat.match(/(\d+)h\s*(\d+)m/);
  if (match) {
    const totalHours = parseInt(match[1]);
    const mins = parseInt(match[2]);
    if (totalHours >= 24) {
      const d = Math.floor(totalHours / 24);
      const h = totalHours % 24;
      return `${d}d ${h > 0 ? `${h}h ` : ''}${mins}m`;
    }
  }
  return tat;
};

export default function App() {
  const [view, setView] = useState<ViewMode>('Operations');
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [layoutSearchQuery, setLayoutSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState('All');
  const [subFilter, setSubFilter] = useState('All');
  const [timeFilter, setTimeFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [lastUpdated, setLastUpdated] = useState(new Date());

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isArchiveOpen, setIsArchiveOpen] = useState(false);
  const [isRestoreModalOpen, setIsRestoreModalOpen] = useState(false);
  const [selectedArchiveItem, setSelectedArchiveItem] = useState<any>(null);
  const [editingVehicle, setEditingVehicle] = useState<Vehicle | null>(null);
  const [uploadHistory, setUploadHistory] = useState<any[]>([]);
  const [archiveData, setArchiveData] = useState<any[]>([]);

  const fileInputRef = React.useRef<HTMLInputElement>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('mode') === 'driver') {
      setView('Driver');
      if (!auth.currentUser) {
        signInAnonymously(auth).catch(err => console.error('Anonymous sign-in failed:', err));
      }
    }
    
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setUser(user);
      setIsAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  const handleLogin = async () => {
    const provider = new GoogleAuthProvider();
    try {
      await signInWithPopup(auth, provider);
    } catch (error) {
      console.error('Login failed:', error);
    }
  };

  const handleLogout = async () => {
    try {
      await auth.signOut();
    } catch (error) {
      console.error('Logout failed:', error);
    }
  };

  useEffect(() => {
    if (!isAuthReady || !user) {
      setVehicles([]);
      setLoading(false);
      return;
    }

    const path = 'vehicles';
    const q = query(collection(db, path), orderBy('lastUpdated', 'desc'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const vehicleData = snapshot.docs.map(doc => doc.data() as Vehicle);
      setVehicles(vehicleData);
      setLastUpdated(new Date());
      setLoading(false);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    });

    return () => unsubscribe();
  }, [isAuthReady, user, refreshTrigger]);

  useEffect(() => {
    if (!isAuthReady || !user) {
      setUploadHistory([]);
      return;
    }

    const path = 'uploadHistory';
    const q = query(collection(db, path), orderBy('uploadedAt', 'desc'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const historyData = snapshot.docs.map(doc => doc.data());
      setUploadHistory(historyData);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    });

    return () => unsubscribe();
  }, [isAuthReady, user, refreshTrigger]);

  useEffect(() => {
    if (!isAuthReady || !user) {
      setArchiveData([]);
      return;
    }

    const path = 'archive';
    const q = query(collection(db, path), orderBy('archivedAt', 'desc'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const archiveData = snapshot.docs.map(doc => doc.data());
      setArchiveData(archiveData);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    });

    return () => unsubscribe();
  }, [isAuthReady, user, refreshTrigger]);

  const excelSerialToTime = (serial: number): string => {
    const totalSeconds = Math.round(serial * 24 * 60 * 60);
    const hours = Math.floor(totalSeconds / 3600) % 24;
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  };

  const excelSerialToDate = (serial: number): string => {
    const date = new Date((serial - 25569) * 86400 * 1000);
    return date.toISOString().split('T')[0].replace(/-/g, '/');
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user) return;

    try {
      setLoading(true);
      const reader = new FileReader();
      reader.onload = async (evt) => {
        const bstr = evt.target?.result;
        const workbook = XLSX.read(bstr, { type: 'binary' });
        const sheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[sheetName];
        const data: any[] = XLSX.utils.sheet_to_json(worksheet);

        const newVehicles: Vehicle[] = data.map((row, index) => {
          let planLoad = row.PlanLoad || row["PLANLOAD"] || row["Plan Load"] || "";
          if (typeof planLoad === 'number') {
            planLoad = excelSerialToTime(planLoad);
          }

          let planDate = row.PlanDate || row["PLANDATE"] || row["Plan Date"] || "";
          if (typeof planDate === 'number') {
            planDate = excelSerialToDate(planDate);
          } else if (typeof planDate === 'string' && planDate.includes('-')) {
            planDate = planDate.replace(/-/g, '/');
          }

          const vehicleId = String(Date.now() + index);
          const vehicle: Vehicle = {
            id: vehicleId,
            queueNumber: row.Queue || 0,
            vehicleNumber: row.VehicleNumber || row["VEHICLE_NUMBER"] || row["Vehicle Number"] || "",
            driverName: row.DriverName || row["DRIVER_NAME"] || row["Driver Name"] || "",
            driverPhone: row.Phone || row["PHONE_NUMBER"] || row["Phone Number"] || "",
            tripNumber: row.TripNumber || row["TRIP_NUMBER"] || row["Trip Number"] || "",
            tripDetail: row.TripDetail || row["Trip Detail"] || "",
            tripId: row.TRIP_ID || row["Trip ID"] || row.tripId || "",
            sub: row.Sub || row["SUB"] || "",
            planLoad: planLoad,
            planDate: planDate,
            status: row.Status || "Waiting",
            checkIn: row.CheckIn || row["Check In"] || null,
            invoiceReceiving: row.InvoiceReceiving || row["Invoice Receiving"] || null,
            checking: row.Checking || null,
            handover: row.Handover || null,
            checkOut: row.CheckOut || row["Check Out"] || null,
            tat: row.TAT || null,
            percentage: row.Percentage || 0,
            isInvoiceCompleted: row.IsInvoiceCompleted || false,
            invoiceTime: row.InvoiceTime || null,
            lastUpdated: new Date().toISOString()
          };
          
          return vehicle;
        });

        const uploadId = String(Date.now());
        
        const chunks = [];
        let currentChunk = [];
        
        newVehicles.forEach((v: Vehicle) => {
          currentChunk.push(v);
          if (currentChunk.length === 490) {
            chunks.push(currentChunk);
            currentChunk = [];
          }
        });
        if (currentChunk.length > 0) {
          chunks.push(currentChunk);
        }

        if (chunks.length === 0) {
          const batch = writeBatch(db);
          const historyRef = doc(db, 'uploadHistory', uploadId);
          batch.set(historyRef, {
            id: uploadId,
            fileName: file.name,
            uploadedAt: new Date().toISOString(),
            rowCount: newVehicles.length,
            status: "Completed",
            planDate: newVehicles[0]?.planDate || "N/A"
          });

          const archiveRef = doc(db, 'archive', uploadId);
          batch.set(archiveRef, {
            uploadId,
            fileName: file.name,
            planDate: newVehicles[0]?.planDate || "N/A",
            data: newVehicles,
            archivedAt: new Date().toISOString()
          });
          await batch.commit();
        } else {
          for (let i = 0; i < chunks.length; i++) {
            const batch = writeBatch(db);
            chunks[i].forEach((v: Vehicle) => {
              const vRef = doc(db, 'vehicles', v.id);
              batch.set(vRef, v);
            });
            
            if (i === chunks.length - 1) {
              const historyRef = doc(db, 'uploadHistory', uploadId);
              batch.set(historyRef, {
                id: uploadId,
                fileName: file.name,
                uploadedAt: new Date().toISOString(),
                rowCount: newVehicles.length,
                status: "Completed",
                planDate: newVehicles[0]?.planDate || "N/A"
              });

              const archiveRef = doc(db, 'archive', uploadId);
              batch.set(archiveRef, {
                uploadId,
                fileName: file.name,
                planDate: newVehicles[0]?.planDate || "N/A",
                data: newVehicles,
                archivedAt: new Date().toISOString()
              });
            }
            
            await batch.commit();
          }
        }
        alert(`Successfully imported ${newVehicles.length} vehicles.`);
        setLoading(false);
      };
      reader.readAsBinaryString(file);
    } catch (error) {
      console.error('Import error:', error);
      alert('Failed to upload file.');
      setLoading(false);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleExport = () => {
    const formatDate = (isoString: string | null) => {
      if (!isoString) return "";
      try {
        return format(parseISO(isoString), 'yyyy/MM/dd HH:mm');
      } catch {
        return isoString || "";
      }
    };

    const exportData = vehicles.map((v, index) => ({
      "SEQ": index + 1,
      "TRIP_ID": v.tripId || "",
      "TRIP_NUMBER": v.tripNumber || "",
      "DRIVER_NAME": v.driverName || "",
      "PHONE_NUMBER": formatPhoneNumber(v.driverPhone),
      "VEHICLE_NUMBER": formatVehicleNumber(v.vehicleNumber),
      "SUB": v.sub || "",
      "PLANDATE": v.planDate || "",
      "PLANLOAD": v.planLoad || "",
      "QUEUE_NUMBER": v.queueNumber || "",
      "STATUS": v.status || "",
      "STAGING_ID (OB)": v.stagingId || "",
      "CHECK_IN": formatDate(v.checkIn),
      "INVOICE_COMPLETED": formatDate(v.invoiceTime),
      "INVOICE_RECEIVING": formatDate(v.invoiceReceiving),
      "CHECKING": formatDate(v.checking),
      "HANDOVER": formatDate(v.handover),
      "CHECK_OUT": formatDate(v.checkOut),
      "TAT": v.tat || "",
      "PERCENTAGE": v.percentage || 0,
      "DRIVER+PHONE_NUMBER": `${v.driverName} / ${formatPhoneNumber(v.driverPhone)}`,
      "VEHICLE+SUB+PLANLOAD": `${formatVehicleNumber(v.vehicleNumber)} / ${v.sub} / ${v.planLoad}`
    }));

    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Vehicles");
    
    XLSX.writeFile(workbook, "vehicles_export.xlsx");
  };

  const deleteHistory = async (id: string) => {
    try {
      const archivedItem = archiveData.find(a => a.uploadId === id);
      const vehiclesToDelete = archivedItem ? archivedItem.data : [];
      
      const chunks = [];
      let currentChunk = [];
      
      vehiclesToDelete.forEach((v: Vehicle) => {
        currentChunk.push(v);
        if (currentChunk.length === 490) {
          chunks.push(currentChunk);
          currentChunk = [];
        }
      });
      if (currentChunk.length > 0) {
        chunks.push(currentChunk);
      }

      if (chunks.length === 0) {
        const batch = writeBatch(db);
        batch.delete(doc(db, 'uploadHistory', id));
        batch.delete(doc(db, 'archive', id));
        await batch.commit();
      } else {
        for (let i = 0; i < chunks.length; i++) {
          const batch = writeBatch(db);
          chunks[i].forEach((v: Vehicle) => {
            batch.delete(doc(db, 'vehicles', v.id));
          });
          
          if (i === chunks.length - 1) {
            batch.delete(doc(db, 'uploadHistory', id));
            batch.delete(doc(db, 'archive', id));
          }
          
          await batch.commit();
        }
      }
    } catch (error) {
      console.error('Failed to delete history:', error);
      handleFirestoreError(error, OperationType.DELETE, 'uploadHistory');
    }
  };

  const archiveHistory = async (id: string) => {
    try {
      const archivedItem = archiveData.find(a => a.uploadId === id);
      if (!archivedItem) return;

      const latestVehicles = archivedItem.data.map((v: any) => {
        const activeVehicle = vehicles.find(active => active.id === v.id);
        return activeVehicle || v;
      });

      // Chunk operations to avoid 500 limit
      const chunks = [];
      let currentChunk = [];
      
      archivedItem.data.forEach((v: Vehicle) => {
        currentChunk.push(v);
        if (currentChunk.length === 490) {
          chunks.push(currentChunk);
          currentChunk = [];
        }
      });
      if (currentChunk.length > 0) {
        chunks.push(currentChunk);
      }

      for (let i = 0; i < chunks.length; i++) {
        const batch = writeBatch(db);
        chunks[i].forEach((v: Vehicle) => {
          batch.delete(doc(db, 'vehicles', v.id));
        });
        
        if (i === chunks.length - 1) {
          const archiveRef = doc(db, 'archive', id);
          batch.update(archiveRef, { data: latestVehicles });
          
          const historyRef = doc(db, 'uploadHistory', id);
          batch.update(historyRef, { status: "Archived" });
        }
        
        await batch.commit();
      }
    } catch (error) {
      console.error('Failed to archive history:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'uploadHistory');
    }
  };

  useEffect(() => {
    // onSnapshot handles fetching
  }, []);

  const restoreTrips = async (archiveId: string, vehicleIds: string[]) => {
    try {
      const archivedItem = archiveData.find(a => a.uploadId === archiveId);
      if (!archivedItem) return;

      const vehiclesToRestore = archivedItem.data.filter((v: any) => vehicleIds.includes(v.id));
      
      const chunks = [];
      let currentChunk = [];
      
      vehiclesToRestore.forEach((v: Vehicle) => {
        currentChunk.push(v);
        if (currentChunk.length === 490) {
          chunks.push(currentChunk);
          currentChunk = [];
        }
      });
      if (currentChunk.length > 0) {
        chunks.push(currentChunk);
      }

      for (let i = 0; i < chunks.length; i++) {
        const batch = writeBatch(db);
        chunks[i].forEach((v: Vehicle) => {
          const vRef = doc(db, 'vehicles', v.id);
          batch.set(vRef, v);
        });

        if (i === chunks.length - 1 && vehicleIds.length === archivedItem.data.length) {
          const historyRef = doc(db, 'uploadHistory', archiveId);
          batch.update(historyRef, { status: "Completed" });
        }

        await batch.commit();
      }

      alert(`Successfully restored ${vehiclesToRestore.length} vehicles.`);
    } catch (error) {
      console.error('Failed to restore trips:', error);
      handleFirestoreError(error, OperationType.WRITE, 'vehicles');
    }
  };

  const stats = useMemo<DailyStats>(() => {
    return {
      total: vehicles.length,
      waiting: vehicles.filter(v => v.status === 'Waiting').length,
      checkIn: vehicles.filter(v => v.status === 'Check In').length,
      invoiceReceiving: vehicles.filter(v => v.status === 'Invoice Receiving').length,
      checking: vehicles.filter(v => v.status === 'Checking').length,
      handover: vehicles.filter(v => v.status === 'Handover').length,
      checkOut: vehicles.filter(v => v.status === 'Check Out').length,
    };
  }, [vehicles]);

  const reportData = useMemo(() => {
    const plans = Array.from(new Set(vehicles.map(v => v.planLoad))).sort((a, b) => String(b).localeCompare(String(a)));
    return plans.map(plan => {
      const planVehicles = vehicles.filter(v => v.planLoad === plan);
      const planStats = {
        plan,
        waiting: planVehicles.filter(v => v.status === 'Waiting').length,
        checkIn: planVehicles.filter(v => v.status === 'Check In').length,
        invoiceReceiving: planVehicles.filter(v => v.status === 'Invoice Receiving').length,
        checking: planVehicles.filter(v => v.status === 'Checking').length,
        handover: planVehicles.filter(v => v.status === 'Handover').length,
        checkOut: planVehicles.filter(v => v.status === 'Check Out').length,
        total: planVehicles.length,
        progress: Math.round((planVehicles.filter(v => v.status === 'Check Out').length / planVehicles.length) * 100) || 0
      };
      return planStats;
    });
  }, [vehicles]);

  const filteredVehicles = useMemo(() => {
    return vehicles.filter(v => {
      const matchesSearch = 
        v.driverName.toLowerCase().includes(searchTerm.toLowerCase()) ||
        v.vehicleNumber.toLowerCase().includes(searchTerm.toLowerCase()) ||
        v.tripNumber.toLowerCase().includes(searchTerm.toLowerCase());
      
      const matchesDate = dateFilter === 'All' || v.planDate === dateFilter;
      const matchesSub = subFilter === 'All' || v.sub === subFilter;
      const matchesTime = timeFilter === 'All' || String(v.planLoad || '').startsWith(timeFilter);
      const matchesStatus = statusFilter === 'All' || v.status === statusFilter;
      
      return matchesSearch && matchesDate && matchesSub && matchesTime && matchesStatus;
    }).sort((a, b) => {
      // Sort by planLoad first, then by tripId, then by id
      const planLoadCompare = String(b.planLoad || '').localeCompare(String(a.planLoad || ''));
      if (planLoadCompare !== 0) return planLoadCompare;
      const tripIdCompare = String(a.tripId || '').localeCompare(String(b.tripId || ''));
      if (tripIdCompare !== 0) return tripIdCompare;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
  }, [vehicles, searchTerm, dateFilter, subFilter, timeFilter, statusFilter]);

  const handleUpdateStatus = async (id: string, currentStatus: VehicleStatus) => {
    const statusOrder: VehicleStatus[] = ['Waiting', 'Check In', 'Invoice Receiving', 'Checking', 'Handover', 'Check Out'];
    const currentIndex = statusOrder.indexOf(currentStatus);
    if (currentIndex === -1 || currentIndex === statusOrder.length - 1) return;

    const nextStatus = statusOrder[currentIndex + 1];
    
    // Check if trying to move to Invoice Receiving without invoice completed
    let queueNumberUpdate = {};
    if (nextStatus === 'Invoice Receiving') {
      const vehicle = vehicles.find(v => v.id === id);
      if (!vehicle?.isInvoiceCompleted) {
        alert('Please complete INV COMP first before advancing to Invoice Receiving.');
        return;
      }
      
      // Calculate queue number per planLoad when moving to Invoice Receiving
      const samePlanLoadVehicles = vehicles.filter(v => v.planLoad === vehicle.planLoad && v.queueNumber > 0);
      const nextQueue = samePlanLoadVehicles.length > 0 
        ? Math.max(...samePlanLoadVehicles.map(v => v.queueNumber)) + 1 
        : 1;
      queueNumberUpdate = { queueNumber: nextQueue };
    }

    const percentage = Math.round(((currentIndex + 1) / (statusOrder.length - 1)) * 100);
    const timestamp = new Date().toISOString();
    
    let tat = null;
    if (nextStatus === 'Check Out') {
      const vehicle = vehicles.find(v => v.id === id);
      if (vehicle?.checkIn) {
        const diff = differenceInMinutes(new Date(), parseISO(vehicle.checkIn));
        const days = Math.floor(diff / (60 * 24));
        const hours = Math.floor((diff % (60 * 24)) / 60);
        const mins = diff % 60;
        tat = `${days > 0 ? `${days}d ` : ''}${hours > 0 ? `${hours}h ` : ''}${mins}m`;
      }
    }

    const updateData: any = { 
      status: nextStatus, 
      lastUpdated: timestamp, 
      percentage,
      tat,
      ...queueNumberUpdate
    };

    // Auto-set timestamps if status is changed
    if (nextStatus === 'Check In') updateData.checkIn = timestamp;
    if (nextStatus === 'Invoice Receiving') updateData.invoiceReceiving = timestamp;
    if (nextStatus === 'Checking') updateData.checking = timestamp;
    if (nextStatus === 'Handover') updateData.handover = timestamp;
    if (nextStatus === 'Check Out') updateData.checkOut = timestamp;

    try {
      const vRef = doc(db, 'vehicles', id);
      await updateDoc(vRef, updateData);
    } catch (error) {
      console.error('Failed to update status:', error);
      handleFirestoreError(error, OperationType.UPDATE, `vehicles/${id}`);
    }
  };

  const toggleInvoice = async (id: string, current: boolean) => {
    const vehicle = vehicles.find(v => v.id === id);
    if (!vehicle) return;

    // Cannot toggle once status reaches Invoice Receiving or later
    const statusOrder: VehicleStatus[] = ['Waiting', 'Check In', 'Invoice Receiving', 'Checking', 'Handover', 'Check Out'];
    const currentIndex = statusOrder.indexOf(vehicle.status);
    if (currentIndex >= statusOrder.indexOf('Invoice Receiving')) {
      alert('Cannot change INV COMP status once Invoice Receiving has started.');
      return;
    }

    const timestamp = new Date().toISOString();

    try {
      const vRef = doc(db, 'vehicles', id);
      await updateDoc(vRef, { 
        isInvoiceCompleted: !current,
        invoiceTime: !current ? timestamp : null,
        lastUpdated: timestamp
      });
    } catch (error) {
      console.error('Failed to toggle invoice:', error);
      handleFirestoreError(error, OperationType.UPDATE, `vehicles/${id}`);
    }
  };

  const handleUpdateStaging = async (id: string, stagingId: string) => {
    try {
      const vRef = doc(db, 'vehicles', id);
      await updateDoc(vRef, { 
        stagingId,
        lastUpdated: new Date().toISOString()
      });
    } catch (error) {
      console.error('Failed to update staging:', error);
      handleFirestoreError(error, OperationType.UPDATE, `vehicles/${id}`);
    }
  };

  const handleReverseStatus = async (id: string, currentStatus: VehicleStatus) => {
    const statusOrder: VehicleStatus[] = ['Waiting', 'Check In', 'Invoice Receiving', 'Checking', 'Handover', 'Check Out'];
    const currentIndex = statusOrder.indexOf(currentStatus);
    if (currentIndex <= 0) return;

    const prevStatus = statusOrder[currentIndex - 1];
    const percentage = Math.round(((currentIndex - 1) / (statusOrder.length - 1)) * 100);
    const timestamp = new Date().toISOString();

    const updateData: any = { 
      status: prevStatus, 
      lastUpdated: timestamp, 
      percentage 
    };

    // Clear the timestamp of the status we are leaving
    if (currentStatus === 'Check In') updateData.checkIn = null;
    if (currentStatus === 'Invoice Receiving') {
      updateData.invoiceReceiving = null;
      updateData.queueNumber = 0;
    }
    if (currentStatus === 'Checking') updateData.checking = null;
    if (currentStatus === 'Handover') updateData.handover = null;
    if (currentStatus === 'Check Out') {
      updateData.checkOut = null;
      updateData.tat = null;
    }

    try {
      const vRef = doc(db, 'vehicles', id);
      await updateDoc(vRef, updateData);
    } catch (error) {
      console.error('Failed to reverse status:', error);
      handleFirestoreError(error, OperationType.UPDATE, `vehicles/${id}`);
    }
  };

  if (!isAuthReady) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-gray-50">
        <div className="flex flex-col items-center gap-4">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
          <p className="text-gray-500 font-medium">Initializing...</p>
        </div>
      </div>
    );
  }

  if (!user && view !== 'Driver') {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-gray-50">
        <div className="bg-white p-8 rounded-2xl shadow-xl border border-gray-100 max-w-md w-full text-center">
          <div className="bg-blue-600 w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-6 shadow-lg shadow-blue-200">
            <Truck className="text-white w-10 h-10" />
          </div>
          <div className="mb-6">
            <img 
              src="https://lh3.googleusercontent.com/d/1Cd3dVNnqheL1GtcAgomBcyylCRw7s8x-" 
              alt="CP Axtra Makro CJ Logistics" 
              className="h-12 mx-auto mb-4"
              referrerPolicy="no-referrer"
            />
            <h1 className="text-2xl font-bold text-gray-900 mb-2">VEHICLETRACKER</h1>
          </div>
          <p className="text-gray-500 mb-8">Sign in to access your logistics dashboard</p>
          <button
            onClick={handleLogin}
            className="w-full flex items-center justify-center gap-3 bg-white border border-gray-300 py-3 px-4 rounded-xl font-semibold text-gray-700 hover:bg-gray-50 transition-colors shadow-sm"
          >
            <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" className="w-5 h-5" alt="Google" />
            Sign in with Google
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col overflow-hidden">
      {view !== 'Monitor' && view !== 'Driver' && (
        <Header 
          stats={stats} 
          view={view} 
          setView={setView} 
          onRefresh={() => setRefreshTrigger(prev => prev + 1)} 
          user={user}
          onLogout={handleLogout}
          layoutSearchQuery={layoutSearchQuery}
          setLayoutSearchQuery={setLayoutSearchQuery}
        />
      )}
      
      <main className="flex-1 overflow-hidden -mt-[13px] -mb-[10px]">
        <AnimatePresence mode="wait">
          {view === 'Operations' && (
            <OperationsView 
              key="ops"
              vehicles={filteredVehicles} 
              searchTerm={searchTerm}
              setSearchTerm={setSearchTerm}
              subFilter={subFilter}
              setSubFilter={setSubFilter}
              timeFilter={timeFilter}
              setTimeFilter={setTimeFilter}
              dateFilter={dateFilter}
              setDateFilter={setDateFilter}
              statusFilter={statusFilter}
              setStatusFilter={setStatusFilter}
              onUpdateStatus={handleUpdateStatus}
              onToggleInvoice={toggleInvoice}
              onUpdateStaging={handleUpdateStaging}
              onAddVehicle={() => {
                setEditingVehicle(null);
                setIsModalOpen(true);
              }}
              onReverse={handleReverseStatus}
              onEdit={(v: Vehicle) => {
                setEditingVehicle(v);
                setIsModalOpen(true);
              }}
              onImport={handleImport}
              onExport={handleExport}
              onShowHistory={() => {
                setIsHistoryOpen(true);
              }}
              onShowArchive={() => {
                setIsArchiveOpen(true);
              }}
              fileInputRef={fileInputRef}
            />
          )}
          {view === 'Monitor' && (
            <MonitorView 
              key="monitor"
              vehicles={vehicles} 
              stats={stats}
              onExit={() => setView('Operations')}
            />
          )}
          {view === 'Report' && (
            <ReportView 
              key="report"
              vehicles={vehicles} 
              stats={stats}
              reportData={reportData}
              onExit={() => setView('Operations')}
            />
          )}
          {view === 'Layout' && (
            <LayoutView 
              key="layout"
              vehicles={vehicles}
              onExit={() => setView('Operations')}
              searchQuery={layoutSearchQuery}
              setSearchQuery={setLayoutSearchQuery}
            />
          )}
          {view === 'Driver' && (
            <DriverView 
              key="driver"
              vehicles={vehicles}
              user={user}
              setView={setView}
              onUpdateStatus={handleUpdateStatus}
            />
          )}
        </AnimatePresence>
      </main>

      <VehicleModal 
        isOpen={isModalOpen} 
        onClose={() => {
          setIsModalOpen(false);
          setEditingVehicle(null);
        }} 
        onSuccess={() => {}}
        vehicle={editingVehicle}
      />

      <UploadHistoryModal 
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        history={uploadHistory}
        onDelete={deleteHistory}
        onArchive={archiveHistory}
      />

      <ArchiveHistoryModal 
        isOpen={isArchiveOpen}
        onClose={() => setIsArchiveOpen(false)}
        history={archiveData}
        onRestoreClick={(item) => {
          setSelectedArchiveItem(item);
          setIsRestoreModalOpen(true);
        }}
      />

      <RestoreTripsModal
        isOpen={isRestoreModalOpen}
        onClose={() => {
          setIsRestoreModalOpen(false);
          setSelectedArchiveItem(null);
        }}
        archiveItem={selectedArchiveItem}
        onRestore={(vehicleIds) => {
          if (selectedArchiveItem) {
            restoreTrips(selectedArchiveItem.uploadId, vehicleIds);
            setIsRestoreModalOpen(false);
            setSelectedArchiveItem(null);
          }
        }}
      />
    </div>
  );
}

function Header({ stats, view, setView, onRefresh, user, onLogout, layoutSearchQuery, setLayoutSearchQuery }: { 
  stats: DailyStats, 
  view: ViewMode, 
  setView: (v: ViewMode) => void, 
  onRefresh: () => void,
  user: FirebaseUser | null,
  onLogout: () => void,
  layoutSearchQuery?: string,
  setLayoutSearchQuery?: (q: string) => void
}) {
  return (
    <header className="bg-white border-b border-gray-200 px-6 py-2 flex items-center justify-between sticky top-0 z-40 shadow-sm">
      <div className="flex items-center gap-8 flex-1">
        <div className="flex items-center gap-2 cursor-pointer group shrink-0" onClick={() => setView('Operations')}>
          <div className="bg-blue-600 p-2 rounded-xl shadow-lg shadow-blue-100 group-hover:scale-110 transition-transform">
            <Truck className="text-white w-6 h-6" />
          </div>
          <div>
            <img 
              src="https://lh3.googleusercontent.com/d/1Cd3dVNnqheL1GtcAgomBcyylCRw7s8x-" 
              alt="CP Axtra Makro CJ Logistics" 
              className="h-6 mb-1"
              referrerPolicy="no-referrer"
            />
            <h1 className="text-xl font-black tracking-tighter text-blue-900 h-[23px] leading-[20px]">VEHICLETRACKER</h1>
            <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest leading-[9px]">Logistics Intelligence</p>
          </div>
        </div>

        <div className="hidden lg:flex items-center gap-6 border-l border-gray-100 pl-8">
          <StatMini icon={<Activity className="w-4 h-4" />} label="Total" value={stats.total} color="text-gray-900" />
          <StatMini icon={<Clock className="w-4 h-4" />} label="Waiting" value={stats.waiting} total={stats.total} color="text-blue-600" />
          <StatMini icon={<Truck className="w-4 h-4" />} label="Check In" value={stats.checkIn} total={stats.total} color="text-red-600" />
          <StatMini icon={<FileText className="w-4 h-4" />} label="Invoice" value={stats.invoiceReceiving} total={stats.total} color="text-orange-600" />
          <StatMini icon={<Search className="w-4 h-4" />} label="Checking" value={stats.checking} total={stats.total} color="text-amber-600" />
          <StatMini icon={<Package className="w-4 h-4" />} label="Handover" value={stats.handover} total={stats.total} color="text-yellow-600" />
          <StatMini icon={<CheckCircle className="w-4 h-4" />} label="Check Out" value={stats.checkOut} total={stats.total} color="text-emerald-600" />
        </div>
      </div>

      <div className="flex items-center gap-4">
        <button 
          onClick={onRefresh}
          className="p-2.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition-all active:rotate-180"
          title="Refresh Data"
        >
          <RefreshCw className="w-5 h-5" />
        </button>

        <div className="flex items-center bg-gray-50 p-1 rounded-xl border border-gray-100">
          <button 
            onClick={() => setView('Operations')}
            className={cn(
              "px-4 py-2 rounded-lg text-xs font-bold transition-all",
              view === 'Operations' ? "bg-white shadow-sm text-blue-600" : "text-gray-500 hover:text-gray-700"
            )}
          >
            Operations
          </button>
          <button 
            onClick={() => setView('Monitor')}
            className={cn(
              "px-4 py-2 rounded-lg text-xs font-bold transition-all",
              view === 'Monitor' ? "bg-white shadow-sm text-blue-600" : "text-gray-500 hover:text-gray-700"
            )}
          >
            Monitor
          </button>
          <button 
            onClick={() => setView('Report')}
            className={cn(
              "px-4 py-2 rounded-lg text-xs font-bold transition-all",
              view === 'Report' ? "bg-white shadow-sm text-blue-600" : "text-gray-500 hover:text-gray-700"
            )}
          >
            Report
          </button>
          <button 
            onClick={() => setView('Layout')}
            className={cn(
              "px-4 py-2 rounded-lg text-xs font-bold transition-all",
              view === 'Layout' ? "bg-white shadow-sm text-blue-600" : "text-gray-500 hover:text-gray-700"
            )}
          >
            Layout
          </button>
        </div>

        {user && (
          <div className="flex items-center gap-3 mr-4 border-r border-gray-100 pr-4">
            {user.photoURL && (
              <img src={user.photoURL} alt={user.displayName || ''} className="w-8 h-8 rounded-full border border-gray-200" referrerPolicy="no-referrer" />
            )}
            <div className="hidden sm:block">
              <p className="text-xs font-bold text-gray-900 leading-none">{user.displayName}</p>
              <p className="text-[10px] text-gray-500 leading-none mt-1">{user.email}</p>
            </div>
            <button 
              onClick={onLogout}
              className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
              title="Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

function StatMini({ icon, label, value, total, color }: { icon: React.ReactNode, label: string, value: number, total?: number, color: string }) {
  const percentage = total && total > 0 ? Math.round((value / total) * 100) : null;
  return (
    <div className="flex items-center gap-2">
      <div className={cn("p-1.5 rounded-lg bg-gray-50", color)}>{icon}</div>
      <div>
        <p className="text-[9px] text-gray-400 font-bold uppercase leading-none tracking-wider mb-1">{label}</p>
        <p className={cn("text-sm font-black leading-none", color)}>{value}</p>
        {percentage !== null && (
          <p className="text-[9px] font-bold text-gray-400 mt-0.5 leading-none">({percentage}%)</p>
        )}
      </div>
    </div>
  );
}

function OperationsView({ 
  vehicles, 
  searchTerm, 
  setSearchTerm, 
  subFilter, 
  setSubFilter, 
  timeFilter, 
  setTimeFilter,
  dateFilter,
  setDateFilter,
  statusFilter,
  setStatusFilter,
  onUpdateStatus,
  onToggleInvoice,
  onUpdateStaging,
  onAddVehicle,
  onReverse,
  onEdit,
  onImport,
  onExport,
  onShowHistory,
  onShowArchive,
  fileInputRef
}: any) {
  const usedOBs = vehicles
    .filter((v: Vehicle) => v.status !== 'Check Out' && v.stagingId)
    .map((v: Vehicle) => v.stagingId);

  return (
    <motion.div 
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="p-6 h-full flex flex-col gap-4 bg-[#f8fafc] overflow-auto"
    >
      <div className="relative flex-1 bg-white rounded-[2rem] border-2 border-gray-50 p-6 shadow-2xl shadow-blue-900/5 flex flex-col gap-6 overflow-hidden">
        {/* Header Toolbar */}
        <div className="flex items-center justify-between gap-4 bg-white p-2 px-4 rounded-2xl border border-gray-100 z-20 shadow-sm mb-1">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center shadow-lg shadow-blue-200">
              <Truck className="w-5 h-5 text-white" />
            </div>
            <div>
              <h2 className="text-lg font-black text-blue-900 tracking-tight uppercase leading-none">Daily Operations</h2>
              <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest mt-1.5 leading-none">Real-time Management</p>
            </div>
          </div>

          <div className="flex-1 max-w-[400px] relative">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4" />
            <input 
              type="text" 
              placeholder="Search Trip ID, Vehicle or Driver..."
              className="w-full pl-12 pr-10 py-2.5 bg-gray-50/50 border border-gray-200 rounded-xl text-xs font-bold focus:border-blue-500 focus:bg-white transition-all shadow-inner outline-none"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
            {searchTerm && (
              <button 
                onClick={() => setSearchTerm('')}
                className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-3 px-4 py-2 bg-gray-50/50 rounded-xl border border-gray-100 shadow-inner">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-wider">Date:</span>
                <select 
                  value={dateFilter}
                  onChange={(e) => setDateFilter(e.target.value)}
                  className="bg-transparent text-[11px] font-black text-blue-600 outline-none cursor-pointer"
                >
                  {['All', ...Array.from(new Set(vehicles.map((v: Vehicle) => v.planDate))).sort((a, b) => String(b).localeCompare(String(a)))].map(o => <option key={o} value={o}>{o}</option>)}
                </select>
              </div>
              <div className="w-px h-4 bg-gray-200 mx-1"></div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-wider">SUB:</span>
                <select 
                  value={subFilter}
                  onChange={(e) => setSubFilter(e.target.value)}
                  className="bg-transparent text-[11px] font-black text-blue-600 outline-none cursor-pointer"
                >
                  {['All', 'SPT', 'BNN', 'Ezie', 'SL'].map(o => <option key={o} value={o}>{o}</option>)}
                </select>
              </div>
              <div className="w-px h-4 bg-gray-200 mx-1"></div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-wider">Time:</span>
                <select 
                  value={timeFilter}
                  onChange={(e) => setTimeFilter(e.target.value)}
                  className="bg-transparent text-[11px] font-black text-blue-600 outline-none cursor-pointer"
                >
                  {['All', ...Array.from(new Set(vehicles.map((v: Vehicle) => v.planLoad))).sort((a, b) => String(b).localeCompare(String(a)))].map(o => <option key={o} value={o}>{o}</option>)}
                </select>
              </div>
              <div className="w-px h-4 bg-gray-200 mx-1"></div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-wider">Status:</span>
                <select 
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="bg-transparent text-[11px] font-black text-blue-600 outline-none cursor-pointer"
                >
                  {['All', 'Waiting', 'Check In', 'Invoice Receiving', 'Checking', 'Handover', 'Check Out'].map(o => <option key={o} value={o}>{o}</option>)}
                </select>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button 
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onAddVehicle();
                }}
                className="bg-blue-600 text-white px-6 py-2.5 rounded-xl font-black text-[10px] hover:bg-blue-700 transition-all shadow-lg shadow-blue-200 uppercase tracking-wider flex items-center gap-2"
              >
                <Truck className="w-3.5 h-3.5" />
                Add
              </button>
              <div className="h-6 w-[1px] bg-gray-100 mx-1"></div>
              <ActionButton 
                icon={<Download className="w-3.5 h-3.5" />} 
                label="Import" 
                onClick={() => fileInputRef.current?.click()} 
              />
              <ActionButton 
                icon={<Upload className="w-3.5 h-3.5" />} 
                label="Export" 
                onClick={onExport}
              />
              <ActionButton 
                icon={<History className="w-3.5 h-3.5" />} 
                label="History" 
                onClick={onShowHistory}
              />
              <ActionButton 
                icon={<Archive className="w-3.5 h-3.5" />} 
                label="Archive" 
                onClick={onShowArchive}
              />
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto pr-2">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {vehicles.map((v: Vehicle) => (
              <VehicleCard 
                key={v.id} 
                vehicle={v} 
                usedOBs={usedOBs}
                onUpdate={() => onUpdateStatus(v.id, v.status)}
                onToggleInvoice={() => onToggleInvoice(v.id, v.isInvoiceCompleted)}
                onUpdateStaging={(stagingId: string) => onUpdateStaging(v.id, stagingId)}
                onReverse={() => onReverse(v.id, v.status)}
                onEdit={() => onEdit(v)}
              />
            ))}
          </div>
        </div>
      </div>
      <input 
        type="file" 
        ref={fileInputRef} 
        className="hidden" 
        accept=".xlsx" 
        onChange={onImport} 
      />
    </motion.div>
  );
}

function VehicleModal({ isOpen, onClose, onSuccess, vehicle }: { isOpen: boolean, onClose: () => void, onSuccess: () => void, vehicle: Vehicle | null }) {
  const [formData, setFormData] = useState({
    seq: '',
    tripId: '',
    planDate: format(new Date(), 'yyyy-MM-dd'),
    tripNumber: '',
    vehicleNumber: '',
    driverName: '',
    driverPhone: '',
    sub: 'Ezie',
    planLoad: '18:30'
  });

  useEffect(() => {
    if (vehicle) {
      setFormData({
        seq: vehicle.seq?.toString() || '',
        tripId: vehicle.tripId || '',
        planDate: vehicle.planDate,
        tripNumber: vehicle.tripNumber,
        vehicleNumber: vehicle.vehicleNumber,
        driverName: vehicle.driverName,
        driverPhone: vehicle.driverPhone,
        sub: vehicle.sub,
        planLoad: vehicle.planLoad
      });
    } else {
      setFormData({
        seq: '',
        tripId: '',
        planDate: format(new Date(), 'yyyy/MM/dd'),
        tripNumber: '',
        vehicleNumber: '',
        driverName: '',
        driverPhone: '',
        sub: 'Ezie',
        planLoad: '18:30'
      });
    }
  }, [vehicle, isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.vehicleNumber || !formData.driverName || !formData.tripNumber) {
      alert('Please fill in required fields (*)');
      return;
    }

    try {
      const timestamp = new Date().toISOString();
      if (vehicle) {
        const vRef = doc(db, 'vehicles', vehicle.id);
        await updateDoc(vRef, {
          ...formData,
          lastUpdated: timestamp
        });
      } else {
        const vehicleId = String(Date.now());
        const vRef = doc(db, 'vehicles', vehicleId);
        const newVehicle: Vehicle = {
          id: vehicleId,
          seq: Number(formData.seq) || 0,
          tripId: formData.tripId || "",
          queueNumber: 0,
          vehicleNumber: formData.vehicleNumber,
          driverName: formData.driverName,
          driverPhone: formData.driverPhone,
          tripNumber: formData.tripNumber,
          tripDetail: formData.tripNumber,
          sub: formData.sub,
          planLoad: formData.planLoad,
          planDate: formData.planDate,
          status: "Waiting",
          checkIn: null,
          invoiceReceiving: null,
          invoiceTime: null,
          checking: null,
          handover: null,
          checkOut: null,
          tat: null,
          percentage: 0,
          isInvoiceCompleted: false,
          lastUpdated: timestamp
        };
        await setDoc(vRef, newVehicle);
      }
      onClose();
    } catch (error) {
      console.error('Failed to save vehicle:', error);
      handleFirestoreError(error, OperationType.WRITE, vehicle ? `vehicles/${vehicle.id}` : 'vehicles');
    }
  };

  const handleDownloadTemplate = () => {
    const headers = [
      'SEQ',
      'TRIP_ID',
      'TRIP_NUMBER',
      'DRIVER_NAME',
      'PHONE_NUMBER',
      'VEHICLE_NUMBER',
      'SUB',
      'PLANLOAD'
    ];
    
    const sampleData = [
      '1',
      'tour-1',
      'tour-52-ST402D-2026-03-25-edXl',
      'John Doe',
      '0812345678',
      'กข1234',
      'EZIE',
      '18:30'
    ];

    const csvContent = [headers.join(','), sampleData.join(',')].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', 'vehicle_template.csv');
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-md p-4">
      <motion.div 
        initial={{ opacity: 0, scale: 0.9, y: 40 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="bg-white rounded-[3rem] shadow-[0_32px_64px_-12px_rgba(0,0,0,0.3)] w-full max-w-2xl overflow-hidden border border-gray-100"
      >
        <div className="p-8 flex items-center justify-between border-b border-gray-100 bg-gray-50/50">
          <div className="flex items-center gap-4">
            <div className="bg-blue-600 p-3 rounded-2xl shadow-lg shadow-blue-200">
              <Truck className="w-6 h-6 text-white" />
            </div>
            <div>
              <h2 className="text-2xl font-black text-gray-900 tracking-tight leading-none">
                {vehicle ? 'Edit Vehicle Plan' : 'Add New Vehicle Plan'}
              </h2>
              <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mt-1.5">
                {vehicle ? 'Update operational details below' : 'Enter operational details below'}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-3 hover:bg-gray-100 rounded-2xl transition-all active:scale-90">
            <X className="w-6 h-6 text-gray-400" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-8 space-y-6 max-h-[70vh] overflow-y-auto custom-scrollbar">
          <div className="grid grid-cols-2 gap-6">
            <div className="space-y-2">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">SEQ</label>
              <input 
                type="number" 
                placeholder="Auto-generated if empty"
                className="w-full p-4 bg-gray-50 border-2 border-transparent rounded-2xl text-sm font-bold focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all"
                value={formData.seq}
                onChange={(e) => setFormData({...formData, seq: e.target.value})}
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Trip ID</label>
              <input 
                type="text" 
                placeholder="e.g. tour-1"
                className="w-full p-4 bg-gray-50 border-2 border-transparent rounded-2xl text-sm font-bold focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all"
                value={formData.tripId}
                onChange={(e) => setFormData({...formData, tripId: e.target.value})}
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Trip Number *</label>
              <input 
                type="text" 
                placeholder="e.g. tour-52-ST402D-..."
                className="w-full p-4 bg-gray-50 border-2 border-transparent rounded-2xl text-sm font-bold focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all"
                value={formData.tripNumber}
                onChange={(e) => setFormData({...formData, tripNumber: e.target.value})}
                required
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Vehicle Number *</label>
              <input 
                type="text" 
                placeholder="e.g. กข1234"
                className="w-full p-4 bg-gray-50 border-2 border-transparent rounded-2xl text-sm font-bold focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all"
                value={formData.vehicleNumber}
                onChange={(e) => setFormData({...formData, vehicleNumber: e.target.value})}
                required
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Driver Name *</label>
              <input 
                type="text" 
                placeholder="e.g. John Doe"
                className="w-full p-4 bg-gray-50 border-2 border-transparent rounded-2xl text-sm font-bold focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all"
                value={formData.driverName}
                onChange={(e) => setFormData({...formData, driverName: e.target.value})}
                required
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Phone Number</label>
              <input 
                type="text" 
                placeholder="081xxxxxxx"
                className="w-full p-4 bg-gray-50 border-2 border-transparent rounded-2xl text-sm font-bold focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all"
                value={formData.driverPhone}
                onChange={(e) => setFormData({...formData, driverPhone: e.target.value})}
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Sub</label>
              <input 
                type="text" 
                placeholder="e.g. SPT"
                className="w-full p-4 bg-gray-50 border-2 border-transparent rounded-2xl text-sm font-bold focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all"
                value={formData.sub}
                onChange={(e) => setFormData({...formData, sub: e.target.value})}
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Planload</label>
              <input 
                type="text" 
                placeholder="e.g. 18:30"
                className="w-full p-4 bg-gray-50 border-2 border-transparent rounded-2xl text-sm font-bold focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all"
                value={formData.planLoad}
                onChange={(e) => setFormData({...formData, planLoad: e.target.value})}
              />
            </div>
          </div>

          <div className="pt-8 flex items-center justify-between border-t border-gray-100">
            <button 
              type="button"
              onClick={handleDownloadTemplate}
              className="flex items-center gap-2 text-blue-600 font-black text-xs hover:underline uppercase tracking-widest w-[85.5938px] h-[32px]"
            >
              <Download className="w-5 h-5" />
              Download Excel Template
            </button>
            <div className="flex items-center gap-4">
              <button 
                type="button"
                onClick={onClose}
                className="px-8 py-4 text-gray-500 font-black text-sm hover:text-gray-700 uppercase tracking-widest"
              >
                Cancel
              </button>
              <button 
                type="submit"
                className="px-10 py-4 bg-blue-600 text-white rounded-2xl font-black shadow-xl shadow-blue-200 hover:bg-blue-700 transition-all active:scale-95 uppercase tracking-widest text-base"
              >
                {vehicle ? 'Update Vehicle' : 'Add Vehicle'}
              </button>
            </div>
          </div>
        </form>
      </motion.div>
    </div>
  );
}

function FilterSelect({ icon, value, onChange, options }: any) {
  return (
    <div className="flex items-center gap-2 bg-gray-50 px-3 py-1.5 rounded-xl border border-gray-100 focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-500 transition-all">
      <span className="text-gray-400">{icon}</span>
      <select 
        className="bg-transparent text-[11px] font-black text-gray-700 focus:outline-none appearance-none pr-4 cursor-pointer"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o: string) => <option key={o} value={o}>{o}</option>)}
      </select>
    </div>
  );
}

function ActionButton({ icon, label, onClick, className }: { icon: React.ReactNode, label: string, onClick?: () => void, className?: string }) {
  return (
    <button 
      onClick={onClick}
      className={cn("flex items-center gap-2 px-3 py-2 rounded-xl text-gray-500 hover:bg-blue-50 hover:text-blue-600 transition-all text-xs font-bold", className)}
    >
      {icon}
      {label}
    </button>
  );
}

function VehicleCard({ 
  vehicle, 
  usedOBs,
  onUpdate, 
  onToggleInvoice, 
  onUpdateStaging,
  onReverse,
  onEdit
}: { 
  vehicle: Vehicle, 
  usedOBs: string[],
  onUpdate: () => void, 
  onToggleInvoice: () => void, 
  onUpdateStaging: (stagingId: string) => void,
  onReverse: () => void,
  onEdit: () => void,
  key?: string 
}) {
  const [showMenu, setShowMenu] = useState(false);
  const statusColors: Record<VehicleStatus, string> = {
    'Waiting': 'status-waiting',
    'Check In': 'status-checkin',
    'Invoice Receiving': 'status-invoice',
    'Checking': 'status-checking',
    'Handover': 'status-handover',
    'Check Out': 'status-checkout'
  };

  const isCompleted = vehicle.status === 'Check Out';
  const isInvoiceStep = vehicle.status === 'Check In';
  const nextStatusIsInvoiceReceiving = isInvoiceStep;

  const stagingOptions = [
    ...Array.from({ length: 35 }, (_, i) => `OB-${String(i + 1).padStart(3, '0')}`),
    ...Array.from({ length: 10 }, (_, i) => `UM-${String(i + 1).padStart(3, '0')}`),
    ...Array.from({ length: 10 }, (_, i) => `IN-${String(i + 1).padStart(3, '0')}`)
  ];
  const statusOrder = ['Waiting', 'Check In', 'Invoice Receiving', 'Checking', 'Handover', 'Check Out'];
  const showQueue = statusOrder.indexOf(vehicle.status) >= statusOrder.indexOf('Invoice Receiving');

  return (
    <div className={cn(
      "bg-white rounded-[2rem] p-4 shadow-sm border border-gray-100 flex flex-col gap-3 relative overflow-hidden group transition-all hover:shadow-2xl hover:shadow-blue-900/10 hover:-translate-y-1.5",
      isCompleted && "bg-emerald-50/20 border-emerald-100"
    )}>
      {/* Top Section: Planload, Queue, Staging, Menu, Trip ID */}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-2">
          {/* Planload */}
          <div className="bg-gray-900 text-white w-20 h-12 rounded-xl flex flex-col items-center justify-center shadow-sm">
            <span className="text-[8px] font-black opacity-60 uppercase tracking-tighter leading-none">Planload</span>
            <span className="text-base font-black leading-none mt-1">{formatPlanLoad(vehicle.planLoad)}</span>
          </div>

          {/* Queue Number */}
          <div className={cn(
            "w-20 h-12 rounded-xl flex flex-col items-center justify-center shadow-inner border transition-all",
            showQueue && vehicle.queueNumber > 0 ? "bg-blue-600 text-white border-blue-500 shadow-blue-200" : "bg-gray-100 text-gray-300 border-gray-200"
          )}>
            <span className="text-[8px] font-black uppercase tracking-tighter leading-none opacity-60">Queue</span>
            <span className="text-xl font-black leading-none mt-0.5">{(showQueue && vehicle.queueNumber) ? vehicle.queueNumber : '-'}</span>
          </div>
        </div>

        <div className="flex flex-col items-end gap-2">
          <div className="flex items-center gap-1 bg-yellow-50 border border-yellow-100 px-2 py-1 rounded-lg w-[105px] justify-end">
            <MapIcon className="w-[18px] h-[18px] text-yellow-600" />
            <select 
              className="bg-transparent text-[13px] font-black text-yellow-700 focus:outline-none appearance-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed w-[60px] text-center"
              value={vehicle.stagingId || ''}
              onChange={(e) => onUpdateStaging(e.target.value)}
              disabled={isCompleted}
            >
              <option value="">No Stage</option>
              {stagingOptions.map(opt => {
                const isUsed = usedOBs.includes(opt) && vehicle.stagingId !== opt;
                return (
                  <option key={opt} value={opt} disabled={isUsed}>
                    {opt} {isUsed ? '(In Use)' : ''}
                  </option>
                );
              })}
            </select>
          </div>
          
          <div className="relative">
            <button 
              onClick={() => setShowMenu(!showMenu)}
              className="p-2 text-gray-300 hover:text-gray-600 hover:bg-gray-50 rounded-xl transition-all"
            >
              <MoreHorizontal className="w-5 h-5" />
            </button>
            
            {showMenu && (
              <>
                <div 
                  className="fixed inset-0 z-10" 
                  onClick={() => setShowMenu(false)}
                />
                <div className="absolute right-0 mt-2 w-40 bg-white rounded-2xl shadow-2xl border border-gray-100 py-2 z-20 overflow-hidden animate-in fade-in zoom-in duration-200">
                  {!isCompleted && (
                    <button 
                      onClick={() => {
                        onEdit();
                        setShowMenu(false);
                      }}
                      className="w-full px-4 py-3 text-left text-xs font-black text-gray-600 hover:bg-blue-50 hover:text-blue-600 flex items-center gap-3 transition-all"
                    >
                      <Edit2 className="w-4 h-4" />
                      EDIT INFO
                    </button>
                  )}
                  <button 
                    onClick={() => {
                      onReverse();
                      setShowMenu(false);
                    }}
                    className="w-full px-4 py-3 text-left text-xs font-black text-orange-600 hover:bg-orange-50 flex items-center gap-3 transition-all"
                  >
                    <RotateCcw className="w-4 h-4" />
                    REVERSE STATUS
                  </button>
                </div>
              </>
            )}
          </div>

        </div>
      </div>

      {/* Vehicle Info */}
      <div className="flex items-start justify-between gap-3 w-full">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <p className="text-[10px] font-black text-gray-400 uppercase tracking-[0.2em]">Trip ID</p>
            {isCompleted && <CheckCircle className="w-3 h-3 text-emerald-500" />}
          </div>
          <h3 className="text-[28px] font-black text-blue-600 leading-none tracking-tight truncate mb-1">{vehicle.tripId}</h3>
          <p className="text-[13px] leading-[21.5px] w-[216px] font-bold text-gray-500 truncate mb-3" title={vehicle.tripNumber}>{vehicle.tripNumber}</p>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 bg-gray-100/80 px-3 py-1 rounded-full shrink-0">
              <Clock className="w-3.5 h-3.5 text-gray-400" />
              <span className={cn("text-[11px] font-bold", vehicle.tat ? "text-emerald-600" : "text-gray-500")}>
                {formatTatDisplay(vehicle.tat) || '--:--'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex-1 min-w-0 text-right">
          <div className="flex items-center justify-end gap-2 mb-1 h-4">
            <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Vehicle Number</p>
          </div>
          <h3 className="text-xl font-black text-blue-600 leading-tight tracking-tight truncate h-6 mb-1">{formatVehicleNumber(vehicle.vehicleNumber)}</h3>
          <div className="flex flex-col items-end gap-1">
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">SUB</span>
              <div className="bg-blue-50 text-blue-700 px-2 py-0.5 rounded-lg text-xs font-black uppercase tracking-wider border border-blue-100/50">
                <span>{vehicle.sub}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Driver Info */}
      <div className="bg-gray-50/50 rounded-2xl p-3 border border-gray-100/50">
        <div className="space-y-1.5">
          <div className="flex items-center gap-3 text-gray-700">
            <User className="w-5 h-5 text-blue-600" />
            <span className="text-lg font-black truncate">{vehicle.driverName}</span>
          </div>
          <div className="flex items-center gap-3 text-gray-700">
            <Phone className="w-5 h-5 text-blue-600" />
            <span className="text-lg font-bold font-mono tracking-tighter">{formatPhoneNumber(vehicle.driverPhone)}</span>
          </div>
        </div>
      </div>

      {/* Status & Progress */}
      <div className="space-y-2">
        <div className="flex justify-between items-end">
          <div>
            <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Current Phase</p>
            <div className={cn(
              "px-3 py-1 rounded-xl text-[10px] font-black uppercase tracking-widest border shadow-sm inline-flex items-center gap-2",
              statusColors[vehicle.status]
            )}>
              <div className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
              {vehicle.status}
            </div>
          </div>
          <div className="text-right">
            <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Cycle Progress</p>
            <p className="text-xl font-black text-blue-900 tracking-tighter">{vehicle.percentage}%</p>
          </div>
        </div>
        <div className="w-full bg-gray-100 h-2 rounded-full overflow-hidden border border-gray-50 shadow-inner">
          <motion.div 
            initial={{ width: 0 }}
            animate={{ width: `${vehicle.percentage}%` }}
            transition={{ type: "spring", stiffness: 50, damping: 15 }}
            className={cn(
              "h-full rounded-full relative",
              isCompleted ? "bg-emerald-500" : "bg-blue-600"
            )}
          >
            <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/20 to-transparent animate-shimmer" />
          </motion.div>
        </div>
      </div>

      {/* INV COMP Button */}
      <div 
        onClick={() => {
          const statusOrder: VehicleStatus[] = ['Waiting', 'Check In', 'Invoice Receiving', 'Checking', 'Handover', 'Check Out'];
          const currentIndex = statusOrder.indexOf(vehicle.status);
          if (currentIndex < statusOrder.indexOf('Invoice Receiving')) {
            onToggleInvoice();
          } else {
            alert('Cannot change INV COMP status once Invoice Receiving has started.');
          }
        }}
        className={cn(
          "w-full h-10 rounded-xl flex flex-col items-center justify-center cursor-pointer transition-all border shadow-sm",
          vehicle.isInvoiceCompleted 
            ? "bg-emerald-500 border-emerald-400 text-white shadow-emerald-100" 
            : "bg-white border-gray-200 text-gray-400 hover:border-blue-300 hover:bg-blue-50/30"
        )}
      >
        <span className="text-[8px] font-black uppercase tracking-widest leading-none mb-1">Inv Comp</span>
        {vehicle.isInvoiceCompleted ? (
          <div className="flex items-center gap-1.5">
            <FileCheck className="w-3.5 h-3.5" />
            <span className="text-xs font-black font-mono">{vehicle.invoiceTime ? format(parseISO(vehicle.invoiceTime), 'HH:mm') : '--:--'}</span>
          </div>
        ) : (
          <span className="text-[10px] font-black">TAP TO COMPLETE INVOICE</span>
        )}
      </div>

      {/* Time Grid */}
      <div className="grid grid-cols-3 gap-1.5">
        <TimeBox label="Check In" time={vehicle.checkIn} icon={<Clock className="w-2.5 h-2.5" />} />
        <TimeBox label="Inv Comp" time={vehicle.invoiceTime} icon={<FileText className="w-2.5 h-2.5" />} />
        <TimeBox label="Inv Recv" time={vehicle.invoiceReceiving} icon={<History className="w-2.5 h-2.5" />} />
        <TimeBox label="Checking" time={vehicle.checking} icon={<Search className="w-2.5 h-2.5" />} />
        <TimeBox label="Handover" time={vehicle.handover} icon={<Package className="w-2.5 h-2.5" />} />
        <TimeBox label="Check Out" time={vehicle.checkOut} icon={<CheckCircle className="w-2.5 h-2.5" />} />
      </div>

      {/* Action Button */}
      <button 
        onClick={onUpdate}
        disabled={isCompleted || (nextStatusIsInvoiceReceiving && !vehicle.isInvoiceCompleted)}
        className={cn(
          "w-full py-3 rounded-2xl text-[13px] font-black flex items-center justify-center gap-3 transition-all active:scale-[0.98] shadow-lg",
          (isCompleted || (nextStatusIsInvoiceReceiving && !vehicle.isInvoiceCompleted))
            ? "bg-gray-400 text-white shadow-none cursor-not-allowed"
            : "bg-blue-600 text-white hover:bg-blue-700 shadow-blue-100 hover:shadow-blue-200",
          isCompleted && "bg-emerald-500 shadow-emerald-100 cursor-default"
        )}
      >
        {isCompleted ? (
          <>
            <div className="bg-white/20 p-1 rounded-lg">
              <CheckCircle className="w-4 h-4" />
            </div>
            PROCESS COMPLETED
          </>
        ) : (
          <>
            ADVANCE TO NEXT STAGE
            <div className="bg-white/20 p-1 rounded-lg">
              <ArrowRight className="w-4 h-4" />
            </div>
          </>
        )}
      </button>
    </div>
  );
}

function TimeBox({ label, time, icon }: { label: string, time: string | null, icon: React.ReactNode }) {
  return (
    <div className={cn(
      "p-1.5 rounded-xl border flex flex-col items-center justify-center transition-all",
      time ? "bg-blue-50/50 border-blue-100" : "bg-gray-50 border-gray-100 opacity-60"
    )}>
      <div className="flex items-center gap-1 mb-1">
        <span className="text-gray-400">{icon}</span>
        <p className="text-[8px] font-black uppercase tracking-widest text-gray-500">{label}</p>
      </div>
      <p className={cn(
        "text-[10px] font-black font-mono tracking-tighter",
        time ? "text-blue-900" : "text-gray-400"
      )}>
        {time ? format(parseISO(time), 'HH:mm') : '--:--'}
      </p>
    </div>
  );
}

function MonitorView({ vehicles, stats, onExit }: { vehicles: Vehicle[], stats: DailyStats, onExit: () => void, key?: string }) {
  const [currentTime, setCurrentTime] = useState(new Date());
  const [selectedPlanload, setSelectedPlanload] = useState<string>('All');
  const [currentPlanIndex, setCurrentPlanIndex] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const planStatus = useMemo(() => {
    const plans = Array.from(new Set(vehicles.map(v => v.planLoad))).sort((a, b) => String(a).localeCompare(String(b)));
    return plans.map(plan => {
      const planVehicles = vehicles.filter(v => v.planLoad === plan);
      return {
        plan,
        total: planVehicles.length,
        completed: planVehicles.filter(v => v.status === 'Check Out').length,
        waiting: planVehicles.filter(v => v.status === 'Waiting').length,
        checkIn: planVehicles.filter(v => v.status === 'Check In').length,
        invoice: planVehicles.filter(v => v.status === 'Invoice Receiving').length,
        invoiceCompleted: planVehicles.filter(v => v.isInvoiceCompleted).length,
        checking: planVehicles.filter(v => v.status === 'Checking').length,
        handover: planVehicles.filter(v => v.status === 'Handover').length,
        checkOut: planVehicles.filter(v => v.status === 'Check Out').length,
        vehicles: planVehicles
      };
    });
  }, [vehicles]);

  // Auto rotate planload status is now handled by the table scroll effect
  useEffect(() => {
    // Rotation logic moved to tableContainerRef effect for synchronization
  }, [planStatus.length]);

  const latestActivity = useMemo(() => {
    return [...vehicles]
      .sort((a, b) => new Date(b.lastUpdated).getTime() - new Date(a.lastUpdated).getTime())
      .slice(0, 15);
  }, [vehicles]);



  const hourlyData = useMemo(() => {
    const hours = ['08:00', '10:00', '12:00', '14:00', '16:00', '18:00', '20:00'];
    return hours.map(hour => ({
      name: hour,
      count: vehicles.filter(v => String(v.planLoad || '').startsWith(hour.split(':')[0])).length
    }));
  }, [vehicles]);

  const tableContainerRef = React.useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = tableContainerRef.current;
    if (!container || planStatus.length === 0) return;
    
    let animationFrameId: number;
    let scrollPos = 0;
    let state: 'holding-top' | 'scrolling' | 'holding-bottom' = 'holding-top';
    let startTime = Date.now();
    
    // Reset scroll when plan changes
    container.scrollTop = 0;
    scrollPos = 0;

    const scroll = () => {
      const now = Date.now();
      const maxScroll = container.scrollHeight - container.clientHeight;
      
      if (maxScroll <= 0) {
        // If no scroll needed, hold for 10s then next plan
        if (now - startTime > 10000) {
          setCurrentPlanIndex(prev => (prev + 1) % planStatus.length);
          startTime = now;
        }
      } else {
        if (state === 'holding-top') {
          if (now - startTime > 5000) {
            state = 'scrolling';
          }
        } else if (state === 'scrolling') {
          scrollPos += 0.6; // Slightly faster scroll
          container.scrollTop = scrollPos;
          if (scrollPos >= maxScroll) {
            state = 'holding-bottom';
            startTime = now;
          }
        } else if (state === 'holding-bottom') {
          if (now - startTime > 5000) {
            setCurrentPlanIndex(prev => (prev + 1) % planStatus.length);
            // Effect will re-run and reset
            return; 
          }
        }
      }
      animationFrameId = requestAnimationFrame(scroll);
    };
    
    animationFrameId = requestAnimationFrame(scroll);
    
    return () => cancelAnimationFrame(animationFrameId);
  }, [planStatus.length, currentPlanIndex]);

  const activityContainerRef = React.useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = activityContainerRef.current;
    if (!container) return;
    
    let animationFrameId: number;
    let scrollPos = 0;
    let isPaused = true;
    let pauseTimeout: NodeJS.Timeout;

    // Reset container to top
    container.scrollTop = 0;

    const startPause = (duration: number) => {
      isPaused = true;
      pauseTimeout = setTimeout(() => {
        isPaused = false;
      }, duration);
    };

    // Initial pause at the top
    startPause(5000);

    const scroll = () => {
      if (!isPaused && container.scrollHeight > container.clientHeight) {
        scrollPos += 0.5;
        
        if (scrollPos >= container.scrollHeight - container.clientHeight) {
          scrollPos = container.scrollHeight - container.clientHeight;
          container.scrollTop = scrollPos;
          
          // Pause at bottom
          isPaused = true;
          pauseTimeout = setTimeout(() => {
            scrollPos = 0;
            container.scrollTop = scrollPos;
            startPause(5000); // Pause at top again
          }, 5000);
        } else {
          container.scrollTop = scrollPos;
        }
      }
      animationFrameId = requestAnimationFrame(scroll);
    };
    
    animationFrameId = requestAnimationFrame(scroll);
    
    return () => {
      cancelAnimationFrame(animationFrameId);
      clearTimeout(pauseTimeout);
    };
  }, [latestActivity]);

  return (
    <motion.div 
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="h-screen bg-gray-50 flex flex-col text-gray-900 overflow-hidden"
    >
      {/* Monitor Header */}
      <div className="p-4 flex items-center justify-between border-b border-gray-200 bg-white sticky top-0 z-50 shadow-sm">
        <div className="flex items-center gap-8">
          <div className="flex items-center gap-3">
            <div className="bg-blue-600 p-2 rounded-xl shadow-lg shadow-blue-500/20">
              <Truck className="text-white w-6 h-6" />
            </div>
            <div>
              <img 
                src="https://lh3.googleusercontent.com/d/1Cd3dVNnqheL1GtcAgomBcyylCRw7s8x-" 
                alt="CP Axtra Makro CJ Logistics" 
                className="h-6 mb-1"
                referrerPolicy="no-referrer"
              />
              <h1 className="text-lg font-black tracking-tighter text-gray-900 h-[23px] leading-[20px]">VEHICLETRACKER MONITOR</h1>
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></span>
                <p className="text-[9px] font-bold text-gray-500 uppercase tracking-widest leading-[9px]">System Live | Real-time Operations</p>
              </div>
            </div>
          </div>

          <div className="hidden xl:flex items-center gap-6 border-l border-gray-100 pl-8">
            <StatMini icon={<Activity className="w-4 h-4" />} label="Total" value={stats.total} color="text-gray-900" />
            <StatMini icon={<Clock className="w-4 h-4" />} label="Waiting" value={stats.waiting} total={stats.total} color="text-blue-600" />
            <StatMini icon={<Truck className="w-4 h-4" />} label="Check In" value={stats.checkIn} total={stats.total} color="text-red-600" />
            <StatMini icon={<FileText className="w-4 h-4" />} label="Invoice" value={stats.invoiceReceiving} total={stats.total} color="text-orange-600" />
            <StatMini icon={<Search className="w-4 h-4" />} label="Checking" value={stats.checking} total={stats.total} color="text-amber-600" />
            <StatMini icon={<Package className="w-4 h-4" />} label="Handover" value={stats.handover} total={stats.total} color="text-lime-600" />
            <StatMini icon={<CheckCircle className="w-4 h-4" />} label="Check Out" value={stats.checkOut} total={stats.total} color="text-emerald-600" />
          </div>
        </div>

        <div className="flex items-center gap-8">
          <div className="text-right">
            <p className="text-[10px] font-bold text-gray-500 uppercase tracking-widest mb-1">Current Time</p>
            <p className="text-3xl font-black font-mono text-gray-900">{format(currentTime, 'HH:mm:ss')}</p>
          </div>
          <button 
            onClick={onExit}
            className="bg-gray-100 hover:bg-gray-200 border border-gray-200 px-6 py-3 rounded-2xl flex items-center gap-2 font-bold transition-all active:scale-95 text-gray-700 text-[13px]"
          >
            <LogOut className="w-5 h-5" />
            Exit
          </button>
        </div>
      </div>

      <div className="flex-1 flex overflow-hidden">
        {/* Sidebar Feed */}
        <div className="w-80 border-r border-gray-200 p-6 flex flex-col gap-8 bg-white overflow-hidden">
          <div className="flex-1 flex flex-col min-h-0">
            <div className="flex items-center justify-between mb-4 shrink-0">
              <h2 className="text-xs font-black text-gray-500 uppercase tracking-widest">Live Activity</h2>
              <span className="text-[8px] bg-blue-100 text-blue-600 px-2 py-0.5 rounded font-bold">REALTIME</span>
            </div>
            <div className="space-y-3 overflow-y-auto flex-1 pr-2" ref={activityContainerRef}>
              {latestActivity.map((v, index) => (
                <div key={v.id} className="flex items-center gap-3 bg-gray-50 p-3 rounded-2xl border border-gray-100 hover:bg-gray-100 transition-colors">
                  <div className={cn(
                    "p-2.5 rounded-xl shadow-sm", 
                    v.status === 'Check Out' ? "bg-emerald-100 text-emerald-600" : 
                    v.status === 'Handover' ? "bg-lime-100 text-lime-600" :
                    v.status === 'Checking' ? "bg-amber-100 text-amber-600" :
                    v.status === 'Invoice Receiving' ? "bg-orange-100 text-orange-600" :
                    v.status === 'Check In' ? "bg-red-100 text-red-600" :
                    "bg-blue-100 text-blue-600"
                  )}>
                    {v.status === 'Check Out' ? <CheckCircle className="w-4 h-4" /> : 
                     v.status === 'Handover' ? <Package className="w-4 h-4" /> :
                     v.status === 'Checking' ? <Search className="w-4 h-4" /> :
                     v.status === 'Invoice Receiving' ? <FileText className="w-4 h-4" /> :
                     v.status === 'Check In' ? <Truck className="w-4 h-4" /> :
                     <Clock className="w-4 h-4" />}
                  </div>
                  <div className="flex-1 min-w-0 max-w-[200px]">
                    <div className="flex justify-between items-start">
                      <p className="text-base font-black text-gray-900 truncate">{formatVehicleNumber(v.vehicleNumber)}</p>
                      <div className="flex items-center gap-1.5">
                        {latestActivity.length > 0 && format(parseISO(v.lastUpdated), 'HH:mm') === format(parseISO(latestActivity[0].lastUpdated), 'HH:mm') && (
                          <span className="w-1.5 h-1.5 bg-red-500 rounded-full animate-pulse"></span>
                        )}
                        <span className="text-[10px] text-gray-500 font-mono">{format(parseISO(v.lastUpdated), 'HH:mm')}</span>
                      </div>
                    </div>
                    <div className="flex justify-between items-center mt-0.5">
                      <div className="flex flex-col min-w-0">
                        <p className="text-[10px] text-gray-500 truncate">{v.driverName}</p>
                        <div className="flex items-center gap-1 mt-0.5">
                          <span className="text-[8px] font-black text-gray-400 uppercase">TRIP</span>
                          <span className="text-[8px] font-black text-gray-600 border border-gray-300 px-1 rounded truncate max-w-[80px]">
                            {v.tripNumber.startsWith('tour-') ? v.tripNumber.split('-').slice(0, 2).join('-') : v.tripNumber}
                          </span>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <div className="flex items-center gap-1">
                          <span className="text-[8px] font-black text-gray-400 uppercase">SUB</span>
                          <span className="text-[8px] font-black text-gray-600 border border-gray-300 px-1 rounded">{v.sub}</span>
                        </div>
                        <span className={cn(
                          "text-[8px] font-black uppercase px-1.5 py-0.5 rounded",
                          v.status === 'Check Out' ? "bg-emerald-100 text-emerald-600" : 
                          v.status === 'Handover' ? "bg-lime-100 text-lime-600" :
                          v.status === 'Checking' ? "bg-amber-100 text-amber-600" :
                          v.status === 'Invoice Receiving' ? "bg-orange-100 text-orange-600" :
                          v.status === 'Check In' ? "bg-red-100 text-red-600" :
                          "bg-blue-100 text-blue-600"
                        )}>{v.status}</span>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="shrink-0">
            <AnimatePresence mode="wait">
              {planStatus.length > 0 && (
                <motion.div
                  key={planStatus[currentPlanIndex].plan}
                  initial={{ rotateX: -90, opacity: 0 }}
                  animate={{ rotateX: 0, opacity: 1 }}
                  exit={{ rotateX: 90, opacity: 0 }}
                  transition={{ duration: 0.5 }}
                  className="bg-white p-5 rounded-[2.5rem] border border-gray-100 shadow-xl shadow-blue-900/5"
                >
                  <div className="flex justify-between items-start mb-5">
                    <div className="flex gap-3">
                      <div className="border-r border-gray-100 pr-4">
                        <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Plandate</p>
                        <p className="text-base font-black text-gray-900 leading-tight whitespace-nowrap">{format(new Date(), 'yyyy-MM-dd')}</p>
                      </div>
                      <div className="pl-2">
                        <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Planload</p>
                        <p className="text-base font-black text-gray-900 leading-tight whitespace-nowrap">{formatPlanLoad(planStatus[currentPlanIndex].plan)} PM</p>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-y-6 gap-x-4">
                    <PlanStatusItem 
                      icon={<Clock className="w-5 h-5" />} 
                      label="WTG" 
                      value={planStatus[currentPlanIndex].waiting} 
                      total={planStatus[currentPlanIndex].total}
                      color="bg-blue-600"
                    />
                    <PlanStatusItem 
                      icon={<Truck className="w-5 h-5" />} 
                      label="CIN" 
                      value={planStatus[currentPlanIndex].checkIn} 
                      total={planStatus[currentPlanIndex].total}
                      color="bg-red-600"
                    />
                    <PlanStatusItem 
                      icon={<FileText className="w-5 h-5" />} 
                      label="IVR" 
                      value={planStatus[currentPlanIndex].invoice} 
                      total={planStatus[currentPlanIndex].total}
                      color="bg-orange-600"
                    />
                    <PlanStatusItem 
                      icon={<Search className="w-5 h-5" />} 
                      label="CHK" 
                      value={planStatus[currentPlanIndex].checking} 
                      total={planStatus[currentPlanIndex].total}
                      color="bg-amber-600"
                    />
                    <PlanStatusItem 
                      icon={<Package className="w-5 h-5" />} 
                      label="HOV" 
                      value={planStatus[currentPlanIndex].handover} 
                      total={planStatus[currentPlanIndex].total}
                      color="bg-lime-600"
                    />
                    <PlanStatusItem 
                      icon={<CheckCircle className="w-5 h-5" />} 
                      label="COT" 
                      value={planStatus[currentPlanIndex].checkOut} 
                      total={planStatus[currentPlanIndex].total}
                      color="bg-emerald-600"
                    />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* Main Table */}
        <div className="flex-1 p-6 flex flex-col bg-gray-50 overflow-hidden">
          <div className="flex items-center justify-between mb-4 shrink-0">
            <div className="flex items-center gap-8">
              <div className="flex items-center gap-3">
                <div className="w-2.5 h-2.5 bg-red-500 rounded-full animate-pulse shadow-[0_0_8px_rgba(239,68,68,0.5)]"></div>
                <h2 className="text-xl font-black uppercase tracking-tighter text-gray-900">Live Queue Monitor</h2>
              </div>
              
              <div className="flex items-center gap-6">
                <div className="h-8 w-px bg-gray-200"></div>
                
                <div>
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-0.5">Plandate</p>
                  <p className="text-base font-black text-gray-900 whitespace-nowrap leading-none">{format(new Date(), 'yyyy-MM-dd')}</p>
                </div>

                <div className="h-8 w-px bg-gray-200"></div>

                <div className="relative">
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-0.5">Planload</p>
                  <p className="text-base font-black text-gray-900 leading-none">
                    {planStatus.length > 0 ? formatPlanLoad(planStatus[currentPlanIndex].plan) : '--:--'} PM
                  </p>
                  {/* Progress Indicators */}
                  <div className="flex gap-1 mt-1.5">
                    {planStatus.map((_, idx) => (
                      <button 
                        key={idx}
                        onClick={() => setCurrentPlanIndex(idx)}
                        className={cn(
                          "h-1.5 rounded-full transition-all duration-500 cursor-pointer hover:bg-blue-400",
                          idx === currentPlanIndex ? "w-6 bg-blue-600" : "w-2 bg-gray-200"
                        )}
                      />
                    ))}
                  </div>
                </div>

                <div className="h-8 w-px bg-gray-200"></div>

                <div>
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-0.5">INV COMP</p>
                  <p className="text-lg font-black text-emerald-600 leading-none">
                    {planStatus.length > 0 ? planStatus[currentPlanIndex].invoiceCompleted : 0} 
                    <span className="text-[11px] text-gray-400 font-bold ml-1">/ {planStatus.length > 0 ? planStatus[currentPlanIndex].total : 0}</span>
                  </p>
                </div>

                <div className="h-8 w-px bg-gray-200"></div>

                <div>
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-0.5">Completion</p>
                  <p className="text-lg font-black text-emerald-600 leading-none">
                    {planStatus.length > 0 ? planStatus[currentPlanIndex].checkOut : 0} 
                    <span className="text-[11px] text-gray-400 font-bold ml-1">/ {planStatus.length > 0 ? planStatus[currentPlanIndex].total : 0}</span>
                  </p>
                </div>

                <div className="h-8 w-px bg-gray-200"></div>

                <div>
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-0.5">Efficiency</p>
                  <p className="text-lg font-black text-blue-600 leading-none">
                    {planStatus.length > 0 && planStatus[currentPlanIndex].total > 0 
                      ? Math.round((planStatus[currentPlanIndex].checkOut / planStatus[currentPlanIndex].total) * 100) 
                      : 0}%
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-[3rem] border border-gray-100 overflow-hidden shadow-2xl shadow-blue-900/5 flex-1 flex flex-col">
            <table className="w-full text-left">
              <thead className="bg-gray-100/80 sticky top-0 z-10 backdrop-blur-md">
                <tr className="text-[11px] font-black text-gray-700 uppercase tracking-widest border-b-2 border-gray-200">
                  <th className="p-6 w-[10%]">Queue</th>
                  <th className="p-6 w-[150px]">Vehicle Info</th>
                  <th className="p-6 w-[300px]">Driver Details</th>
                  <th className="p-6 w-[15%]">Trip Reference</th>
                  <th className="p-6 min-w-[200px]">Operational Status</th>
                  <th className="p-6 w-[10%]">TAT</th>
                  <th className="p-6 w-[10%]">Updated</th>
                </tr>
              </thead>
            </table>
            <div className="flex-1 overflow-y-auto scroll-smooth" ref={tableContainerRef}>
              <table className="w-full text-left">
                {planStatus.length > 0 && [planStatus[currentPlanIndex]].map(plan => {
                  const sortedVehicles = [...plan.vehicles].sort((a, b) => {
                    const queueA = a.queueNumber || 0;
                    const queueB = b.queueNumber || 0;
                    if (queueA !== queueB) return queueA - queueB;
                    
                    const timeA = a.checkIn ? new Date(a.checkIn).getTime() : 0;
                    const timeB = b.checkIn ? new Date(b.checkIn).getTime() : 0;
                    if (timeA !== timeB) return timeA - timeB;
                    
                    return a.id.localeCompare(b.id);
                  });

                  if (sortedVehicles.length === 0) return null;

                  return (
                    <tbody key={plan.plan} className="divide-y divide-gray-100">
                      <tr className="bg-gray-100/50">
                        <td colSpan={7} className="px-6 py-3">
                          <div className="flex items-center gap-3">
                            <div className="bg-gray-800 text-white px-3 py-1 rounded-lg text-xs font-black uppercase tracking-widest">
                              Planload {formatPlanLoad(plan.plan)}
                            </div>
                            <div className="text-xs font-bold text-gray-500">
                              {plan.vehicles.length} Vehicles
                            </div>
                          </div>
                        </td>
                      </tr>
                      {sortedVehicles.map(v => (
                        <tr key={v.id} className="group hover:bg-gray-50 transition-all">
                          <td className="p-6 w-[10%]">
                            <div className="flex items-center gap-3">
                              <div className="w-8 flex justify-center shrink-0">
                                {v.isInvoiceCompleted && (
                                  <div className="bg-emerald-100 p-1.5 rounded-full" title="Invoice Completed">
                                    <FileCheck className="w-5 h-5 text-emerald-600 shrink-0" />
                                  </div>
                                )}
                              </div>
                              <div className={cn(
                                "w-14 h-14 rounded-2xl flex flex-col items-center justify-center shadow-sm transition-transform group-hover:scale-110 shrink-0",
                                v.status === 'Check Out' ? "bg-emerald-100 text-emerald-700" : 
                                v.status === 'Handover' ? "bg-lime-100 text-lime-700" :
                                v.status === 'Checking' ? "bg-amber-100 text-amber-700" :
                                v.status === 'Invoice Receiving' ? "bg-orange-100 text-orange-700" :
                                v.status === 'Check In' ? "bg-red-100 text-red-700" :
                                "bg-blue-100 text-blue-700"
                              )}>
                                <span className="text-[8px] font-bold leading-none opacity-70">{formatPlanLoad(v.planLoad)}</span>
                                <span className="text-2xl font-black leading-none">{v.queueNumber > 0 ? v.queueNumber : '-'}</span>
                              </div>
                            </div>
                          </td>
                          <td className="p-6 w-[150px]">
                            <p className="text-2xl font-black tracking-tight text-gray-900">{formatVehicleNumber(v.vehicleNumber)}</p>
                            <span className="text-[10px] font-bold text-blue-600 uppercase tracking-widest">{v.sub}</span>
                          </td>
                          <td className="p-6 w-[300px]">
                            <p className="text-lg font-black text-gray-900 mb-1">{v.driverName}</p>
                            <p className="text-[10px] text-gray-500 font-mono">{formatPhoneNumber(v.driverPhone)}</p>
                          </td>
                          <td className="p-6 w-[15%]">
                            <p className="text-lg font-black text-blue-600 leading-none mb-1">{v.tripDetail}</p>
                            <p className="text-[8px] text-gray-500 font-mono truncate max-w-[150px]">{v.tripNumber}</p>
                          </td>
                          <td className="p-6 min-w-[200px]">
                            <div className={cn(
                              "px-4 py-2 rounded-xl inline-block text-center border transition-all",
                              v.status === 'Check Out' ? "bg-emerald-50 border-emerald-200 text-emerald-600" : 
                              v.status === 'Handover' ? "bg-lime-50 border-lime-200 text-lime-600" :
                              v.status === 'Checking' ? "bg-amber-50 border-amber-200 text-amber-600" :
                              v.status === 'Invoice Receiving' ? "bg-orange-50 border-orange-200 text-orange-600" :
                              v.status === 'Check In' ? "bg-red-50 border-red-200 text-red-600" :
                              "bg-blue-50 border-blue-200 text-blue-600"
                            )}>
                              <p className="text-xs font-black uppercase tracking-widest">{v.status}</p>
                            </div>
                          </td>
                          <td className="p-6 w-[10%]">
                            {v.tat ? (
                              <div className="flex flex-col">
                                <span className="text-xl font-black text-emerald-600">{formatTatDisplay(v.tat)}</span>
                                <span className="text-[8px] text-gray-500 font-bold uppercase">Total Time</span>
                              </div>
                            ) : (
                              <span className="text-gray-400 font-black">--:--</span>
                            )}
                          </td>
                          <td className="p-6 w-[10%]">
                            <div className="flex items-center gap-2 text-gray-500">
                              <Clock className="w-4 h-4 text-blue-500" />
                              <span className="text-base font-bold font-mono">{format(parseISO(v.lastUpdated), 'HH:mm')}</span>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  );
                })}
              </table>
            </div>
          </div>
        </div>
      </div>
      
      <div className="p-4 flex justify-between items-center px-8 text-[10px] font-bold text-gray-500 uppercase tracking-widest border-t border-gray-200 bg-white">
        <div>VehicleTracker Monitor System • v2.4.0</div>
        <div className="flex gap-6">
          <span>Server Status: <span className="text-emerald-500">Optimal</span></span>
          <span>Last Sync: {format(new Date(), 'HH:mm:ss')}</span>
        </div>
        <div>© 2026 AFC IT Support</div>
      </div>
    </motion.div>
  );
}

function MonitorStat({ icon, label, value, total, color }: { icon: React.ReactNode, label: string, value: number, total: number, color: string }) {
  return (
    <div className="flex items-center gap-3">
      <div className={cn("p-2 rounded-xl", color)}>{icon}</div>
      <div>
        <div className="flex items-center gap-1">
          <p className="text-lg font-black">{value}</p>
          <p className="text-[8px] text-gray-500">({total > 0 ? Math.round((value / total) * 100) : 0}%)</p>
        </div>
        <p className="text-[8px] text-gray-400 font-bold uppercase leading-none">{label}</p>
      </div>
    </div>
  );
}

function PlanStatusItem({ icon, label, value, total, color }: { icon: React.ReactNode, label: string, value: number, total: number, color: string }) {
  const percentage = total > 0 ? Math.round((value / total) * 100) : 0;
  const bgClass = color.replace('bg-', 'bg-').replace('-600', '-100');
  const textClass = color.replace('bg-', 'text-');

  return (
    <div className="flex items-center gap-2.5">
      <div className={cn("w-9 h-9 rounded-xl shadow-sm flex items-center justify-center shrink-0", bgClass, textClass)}>
        {React.cloneElement(icon as React.ReactElement, { className: 'w-4 h-4' })}
      </div>
      <div className="flex flex-col">
        <p className="text-[8px] font-black text-gray-400 uppercase tracking-widest leading-none mb-1">{label}</p>
        <p className="text-lg font-black text-gray-900 leading-none">{value}</p>
        <p className="text-[8px] font-bold text-gray-400 mt-0.5">({percentage}%)</p>
      </div>
    </div>
  );
}

function MiniMonitorStat({ icon, label, value, total }: { icon: React.ReactNode, label: string, value: number, total: number }) {
  const percentage = total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <div className="flex flex-col items-center bg-white/5 p-2 rounded-2xl border border-white/5">
      <div className="p-1.5 rounded-lg bg-blue-600/20 text-blue-400 mb-1">{icon}</div>
      <p className="text-[8px] font-bold text-gray-500 uppercase">{label}</p>
      <p className="text-base font-black">{value}</p>
      <p className="text-[8px] text-gray-600 font-bold">({percentage}%)</p>
    </div>
  );
}

function ReportView({ vehicles, stats, onExit, reportData }: { vehicles: Vehicle[], stats: DailyStats, onExit: () => void, reportData: any[], key?: string }) {
  const exportToPDF = async () => {
    const element = document.getElementById('report-content');
    if (!element) return;
    
    try {
      // Use toPng from html-to-image which has better support for modern CSS like oklch
      const imgData = await toPng(element, { 
        pixelRatio: 2,
        backgroundColor: '#f8fafc',
        // Ensure we capture the full width even if the screen is smaller
        width: 1200, 
        style: {
          width: '1200px',
          maxWidth: 'none',
          margin: '0',
          padding: '40px'
        }
      });
      
      const img = new Image();
      img.src = imgData;
      await new Promise((resolve) => {
        img.onload = resolve;
      });

      const imgWidth = img.width;
      const imgHeight = img.height;
      
      const pdfWidth = 210;
      const pdfHeight = (imgHeight * pdfWidth) / imgWidth;
      
      const pdf = new jsPDF('p', 'mm', [pdfWidth, pdfHeight]);
      pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, pdfHeight);
      pdf.save(`daily-operations-report-${format(new Date(), 'yyyy-MM-dd')}.pdf`);
    } catch (error) {
      console.error('Error generating PDF:', error);
    }
  };

  const captureImage = async () => {
    const element = document.getElementById('report-content');
    if (!element) return;
    
    try {
      const imgData = await toPng(element, { 
        pixelRatio: 2,
        backgroundColor: '#f8fafc',
        width: 1200,
        style: {
          width: '1200px',
          maxWidth: 'none',
          margin: '0',
          padding: '40px'
        }
      });

      const link = document.createElement('a');
      link.download = `daily-operations-report-${format(new Date(), 'yyyy-MM-dd')}.png`;
      link.href = imgData;
      link.click();
    } catch (error) {
      console.error('Error capturing image:', error);
    }
  };

  const avgTatFormatted = useMemo(() => {
    const completedVehicles = vehicles.filter(v => v.status === 'Check Out' && v.checkIn && v.checkOut);
    if (completedVehicles.length === 0) return '0m';
    
    const totalMins = completedVehicles.reduce((acc, v) => {
      const diff = differenceInMinutes(parseISO(v.checkOut!), parseISO(v.checkIn!));
      return acc + diff;
    }, 0);
    
    const avgMins = Math.round(totalMins / completedVehicles.length);
    const d = Math.floor(avgMins / (60 * 24));
    const h = Math.floor((avgMins % (60 * 24)) / 60);
    const m = avgMins % 60;
    
    return `${d > 0 ? `${d}d ` : ''}${h > 0 ? `${h}h ` : ''}${m}m`;
  }, [vehicles]);

  const subPerformance = useMemo(() => {
    const subs = ['SPT', 'BNN', 'Ezie', 'SL'];
    return subs.map(sub => {
      const subVehicles = vehicles.filter(v => v.sub === sub);
      const completed = subVehicles.filter(v => v.status === 'Check Out').length;
      
      let subAvgTat = '--';
      const subCompletedWithTime = subVehicles.filter(v => v.status === 'Check Out' && v.checkIn && v.checkOut);
      if (subCompletedWithTime.length > 0) {
        const subTotalMins = subCompletedWithTime.reduce((acc, v) => {
          const diff = differenceInMinutes(parseISO(v.checkOut!), parseISO(v.checkIn!));
          return acc + diff;
        }, 0);
        const subAvgMins = Math.round(subTotalMins / subCompletedWithTime.length);
        const sd = Math.floor(subAvgMins / (60 * 24));
        const sh = Math.floor((subAvgMins % (60 * 24)) / 60);
        const sm = subAvgMins % 60;
        subAvgTat = `${sd > 0 ? `${sd}d ` : ''}${sh > 0 ? `${sh}h ` : ''}${sm}m`;
      }

      return {
        sub,
        total: subVehicles.length,
        completed,
        progress: subVehicles.length > 0 ? Math.round((completed / subVehicles.length) * 100) : 0,
        avgTat: subAvgTat
      };
    });
  }, [vehicles]);

  const pieData = [
    { name: 'Done', value: stats.checkOut, color: '#10b981' },
    { name: 'Remaining', value: stats.total - stats.checkOut, color: '#f1f5f9' },
  ];

  const barData = [
    { name: 'Waiting', value: stats.waiting, color: '#2563eb' },
    { name: 'Check In', value: stats.checkIn, color: '#ef4444' },
    { name: 'Invoice', value: stats.invoiceReceiving, color: '#f97316' },
    { name: 'Checking', value: stats.checking, color: '#f59e0b' },
    { name: 'Handover', value: stats.handover, color: '#84cc16' },
    { name: 'Check Out', value: stats.checkOut, color: '#10b981' },
  ];

  return (
    <motion.div 
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.98 }}
      className="fixed inset-0 z-50 bg-[#f8fafc] overflow-y-auto p-6 md:p-12"
    >
      <div className="max-w-6xl mx-auto" id="report-content">
        <div className="flex items-center justify-between mb-12">
          <div className="flex items-center gap-4">
            <div className="bg-blue-600 p-3 rounded-2xl shadow-xl shadow-blue-100">
              <BarChart3 className="text-white w-8 h-8" />
            </div>
            <div>
              <h1 className="text-3xl font-black tracking-tighter text-blue-900">Daily Operations Report</h1>
              <div className="flex items-center gap-4 mt-1">
                <div className="flex items-center gap-1 text-gray-400 text-sm font-bold">
                  <Clock className="w-4 h-4" />
                  {format(new Date(), 'EEEE, MMMM do yyyy')}
                </div>
                <div className="flex items-center gap-1 text-gray-400 text-sm font-bold">
                  <Activity className="w-4 h-4" />
                  Live Feed Active
                </div>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-4" data-html2canvas-ignore>
            <button 
              onClick={captureImage}
              className="bg-white border border-gray-200 text-gray-900 px-6 py-3 rounded-2xl flex items-center gap-2 font-bold shadow-sm hover:bg-gray-50 transition-all"
            >
              <Download className="w-5 h-5" />
              Capture
            </button>
            <button 
              onClick={exportToPDF}
              className="bg-white border border-gray-200 text-gray-900 px-6 py-3 rounded-2xl flex items-center gap-2 font-bold shadow-sm hover:bg-gray-50 transition-all"
            >
              <FileDown className="w-5 h-5" />
              Export PDF
            </button>
            <button 
              onClick={() => onExit()}
              className="bg-blue-600 text-white px-6 py-3 rounded-2xl flex items-center gap-2 font-bold shadow-lg shadow-blue-100 hover:bg-blue-700 transition-all"
            >
              <LayoutDashboard className="w-5 h-5" />
              Back to Operations
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 mb-12">
          <div className="lg:col-span-2 flex flex-col gap-8">
            <div className="bg-white rounded-[40px] p-8 border border-gray-100 shadow-sm flex flex-col md:flex-row items-center gap-12">
              <div className="w-48 h-48 relative">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={pieData}
                      innerRadius={60}
                      outerRadius={80}
                      paddingAngle={8}
                      dataKey="value"
                      stroke="none"
                    >
                      {pieData.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.color} />
                      ))}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-4xl font-black text-blue-900">{stats.total > 0 ? Math.round((stats.checkOut / stats.total) * 100) : 0}%</span>
                  <span className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">Complete</span>
                </div>
              </div>
              <div className="flex-1">
                <h3 className="text-2xl font-black text-blue-900 mb-2">Overall Progress</h3>
                <p className="text-base text-gray-400 font-bold mb-6 leading-relaxed">
                  Real-time visualization of the total vehicle loading cycle. 
                  Currently <span className="text-blue-600">{stats.checkOut}</span> out of <span className="text-blue-600">{stats.total}</span> vehicles have completed the full process.
                </p>
                <div className="grid grid-cols-2 gap-4">
                  <div className="bg-emerald-50 p-4 rounded-2xl border border-emerald-100">
                    <p className="text-[10px] font-bold text-emerald-600 uppercase tracking-widest mb-1">Completed</p>
                    <p className="text-2xl font-black text-emerald-700">{stats.checkOut}</p>
                  </div>
                  <div className="bg-blue-50 p-4 rounded-2xl border border-blue-100">
                    <p className="text-[10px] font-bold text-blue-600 uppercase tracking-widest mb-1">In Progress</p>
                    <p className="text-2xl font-black text-blue-700">{stats.total - stats.checkOut}</p>
                  </div>
                </div>
              </div>
            </div>

            {/* Sub-contractor Performance */}
            <div>
              <div className="flex items-center justify-between mb-6">
                <h3 className="text-xs font-black text-gray-400 uppercase tracking-widest">Sub-contractor Performance</h3>
                <div className="h-px flex-1 bg-gray-100 mx-6"></div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {subPerformance.map(sub => (
                  <div key={sub.sub} className="bg-white rounded-3xl p-6 border border-gray-100 shadow-sm hover:shadow-xl hover:shadow-blue-900/5 transition-all">
                    <div className="flex justify-between items-start mb-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center text-blue-600">
                          <Truck className="w-5 h-5" />
                        </div>
                        <div>
                          <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Sub-contractor</p>
                          <h4 className="text-xl font-black text-blue-900">{sub.sub}</h4>
                        </div>
                      </div>
                      <div className="bg-blue-50 text-blue-600 px-3 py-1 rounded-xl text-xs font-black">
                        {sub.completed}/{sub.total}
                      </div>
                    </div>
                    <div className="flex items-end justify-between mb-2">
                      <p className="text-xs font-bold text-gray-500">Progress</p>
                      <p className="text-lg font-black text-blue-600">{sub.progress}%</p>
                    </div>
                    <div className="w-full bg-gray-50 h-2 rounded-full overflow-hidden border border-gray-100">
                      <div className="h-full bg-blue-600 rounded-full" style={{ width: `${sub.progress}%` }}></div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-brand-dark rounded-[40px] p-8 text-white relative overflow-hidden shadow-2xl shadow-blue-900/20">
              <div className="absolute top-0 right-0 w-64 h-64 bg-blue-600/10 rounded-full blur-3xl -mr-32 -mt-32"></div>
              <div className="flex justify-between items-start mb-10 relative z-10">
                <div>
                  <p className="text-[10px] font-black uppercase tracking-widest text-gray-500 mb-1">Efficiency Metrics</p>
                  <h4 className="text-xl font-bold">Operational Performance</h4>
                </div>
                <div className="bg-blue-600/20 p-2 rounded-xl">
                  <Activity className="w-6 h-6 text-blue-400" />
                </div>
              </div>
              <div className="flex flex-col md:flex-row items-end justify-between gap-8 relative z-10">
                <div>
                  <div className="flex items-baseline gap-2">
                    <h2 className="text-6xl font-black text-white">{avgTatFormatted}</h2>
                    <span className="text-emerald-400 text-base font-bold">↓ {Math.round(Math.random() * 15 + 5)}%</span>
                  </div>
                  <p className="text-xs font-bold text-gray-500 uppercase tracking-widest mt-2">Avg. Processing Time / Vehicle</p>
                </div>
                <div className="flex gap-8">
                  <div className="text-right">
                    <p className="text-[10px] font-bold text-gray-500 uppercase tracking-widest mb-1">On Time</p>
                    <p className="text-3xl font-black text-emerald-400">{stats.checkOut}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-[10px] font-bold text-gray-500 uppercase tracking-widest mb-1">Delayed</p>
                    <p className="text-3xl font-black text-red-400">{stats.waiting}</p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-[40px] p-8 border border-gray-100 shadow-sm flex flex-col h-full">
            <h3 className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-8">Progress By Status</h3>
            <div className="flex-1 flex flex-col justify-between">
              {barData.map((item) => (
                <div key={item.name} className="space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: item.color }}></div>
                      <p className="text-sm font-black text-blue-900">{item.name}</p>
                    </div>
                    <div className="text-right">
                      <span className="text-sm font-black text-gray-900">{item.value}</span>
                      <span className="text-[9px] text-gray-400 font-bold ml-1">({stats.total > 0 ? Math.round((item.value / stats.total) * 100) : 0}%)</span>
                    </div>
                  </div>
                  <div className="w-full bg-gray-50 h-1.5 rounded-full overflow-hidden border border-gray-100">
                    <motion.div 
                      initial={{ width: 0 }}
                      animate={{ width: `${stats.total > 0 ? (item.value / stats.total) * 100 : 0}%` }}
                      className="h-full rounded-full" 
                      style={{ backgroundColor: item.color }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="bg-white rounded-[40px] p-8 border border-gray-100 shadow-sm overflow-hidden">
          <div className="flex items-center justify-between mb-10">
            <div>
              <h3 className="text-xl font-black text-blue-900">Hand Over Progress By Plan</h3>
              <p className="text-xs text-gray-400 font-bold mt-1">Detailed breakdown of operational status across all time slots.</p>
            </div>
            <div className="flex items-center gap-6">
              <div className="flex items-center gap-2">
                <div className="w-3 h-3 bg-emerald-500 rounded-full"></div>
                <span className="text-[10px] font-bold uppercase text-gray-500">Completed</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-3 h-3 bg-blue-600 rounded-full"></div>
                <span className="text-[10px] font-bold uppercase text-gray-500">Active</span>
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="text-[10px] font-black text-gray-400 uppercase tracking-widest border-b border-gray-100">
                  <th className="pb-6">Plan Load</th>
                  <th className="pb-6">Waiting</th>
                  <th className="pb-6">Check In</th>
                  <th className="pb-6">Invoice</th>
                  <th className="pb-6">Checking</th>
                  <th className="pb-6">Handover</th>
                  <th className="pb-6">Check Out</th>
                  <th className="pb-6">Total</th>
                  <th className="pb-6 text-right">Progress</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {reportData.map((row) => (
                  <tr key={row.plan} className="text-base font-bold hover:bg-gray-50/50 transition-colors">
                    <td className="py-5 text-blue-900 font-black">{row.plan}</td>
                    <td className="py-5 text-gray-400">{row.waiting}</td>
                    <td className="py-5 text-gray-400">{row.checkIn}</td>
                    <td className="py-5 text-gray-400">{row.invoiceReceiving}</td>
                    <td className="py-5 text-gray-400">{row.checking}</td>
                    <td className="py-5 text-gray-400">{row.handover}</td>
                    <td className="py-5 text-emerald-500 font-black">{row.checkOut}</td>
                    <td className="py-5 font-black">{row.total}</td>
                    <td className="py-5">
                      <div className="flex items-center justify-end gap-4">
                        <div className="w-24 bg-gray-100 h-1.5 rounded-full overflow-hidden">
                          <div className="h-full bg-blue-600" style={{ width: `${row.progress}%` }}></div>
                        </div>
                        <span className="text-[10px] font-black text-blue-600 min-w-[30px] text-right">{row.progress}%</span>
                      </div>
                    </td>
                  </tr>
                ))}
                <tr className="bg-brand-dark text-white">
                  <td className="py-6 pl-8 rounded-l-3xl text-lg font-black">TOTAL</td>
                  <td className="py-6 text-lg font-black">{stats.waiting}</td>
                  <td className="py-6 text-lg font-black">{stats.checkIn}</td>
                  <td className="py-6 text-lg font-black">{stats.invoiceReceiving}</td>
                  <td className="py-6 text-lg font-black">{stats.checking}</td>
                  <td className="py-6 text-lg font-black">{stats.handover}</td>
                  <td className="py-6 text-lg font-black text-emerald-400">{stats.checkOut}</td>
                  <td className="py-6 text-lg font-black text-blue-400">{stats.total}</td>
                  <td className="py-6 pr-8 rounded-r-3xl text-2xl font-black text-right">
                    {stats.total > 0 ? Math.round((stats.checkOut / stats.total) * 100) : 0}%
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </motion.div>
  );
}

function LayoutView({ vehicles, onExit, searchQuery, setSearchQuery }: { vehicles: Vehicle[], onExit: () => void, key?: string, searchQuery?: string, setSearchQuery?: (q: string) => void }) {
  const dockRef = React.useRef<HTMLDivElement>(null);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const layoutWrapperRef = React.useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [planloadFilter, setPlanloadFilter] = useState<string>('All');
  const [subFilter, setSubFilter] = useState<string>('All');

  // Unified scale effect
  useEffect(() => {
    const handleResize = () => {
      if (!containerRef.current || !layoutWrapperRef.current) return;
      
      const containerWidth = containerRef.current.offsetWidth - 32; // Account for padding
      const containerHeight = containerRef.current.offsetHeight - 32; 
      
      const contentWidth = layoutWrapperRef.current.scrollWidth;
      const contentHeight = layoutWrapperRef.current.scrollHeight;
      
      const scaleX = containerWidth / contentWidth;
      const scaleY = containerHeight / contentHeight;
      
      const minScale = Math.min(scaleX, scaleY);
      
      if (minScale < 1) {
        setScale(minScale);
      } else {
        setScale(1);
      }
    };

    const resizeObserver = new ResizeObserver(handleResize);
    if (containerRef.current) resizeObserver.observe(containerRef.current);
    
    // Initial calculation
    setTimeout(handleResize, 100);

    return () => resizeObserver.disconnect();
  }, []);

  const uniquePlanloads = useMemo(() => {
    const plans = vehicles.map(v => formatPlanLoad(v.planLoad)).filter(Boolean);
    return ['All', ...Array.from(new Set(plans))].sort();
  }, [vehicles]);

  const uniqueSubs = useMemo(() => {
    const subs = vehicles.map(v => v.sub).filter(Boolean);
    return ['All', ...Array.from(new Set(subs))].sort();
  }, [vehicles]);

  const isVehicleFiltered = (vehicle: Vehicle) => {
    if (!vehicle) return false;
    const matchesPlan = planloadFilter === 'All' || formatPlanLoad(vehicle.planLoad) === planloadFilter;
    const matchesSub = subFilter === 'All' || vehicle.sub === subFilter;
    return matchesPlan && matchesSub;
  };

  const isFilterActive = planloadFilter !== 'All' || subFilter !== 'All';

  const getVehicleAtStaging = (stagingId: string) => {
    return vehicles.find(v => v.stagingId === stagingId && v.status !== 'Check Out');
  };

  const searchedVehicle = useMemo(() => {
    if (!searchQuery) return null;
    
    let query = searchQuery.toLowerCase().trim();
    if (/^\d+$/.test(query)) {
      query = `tour-${query}`;
    }

    return vehicles.find(v => 
      v.tripNumber.toLowerCase().includes(query) ||
      v.vehicleNumber.toLowerCase().includes(query) ||
      (v.stagingId && v.stagingId.toLowerCase().includes(query))
    );
  }, [vehicles, searchQuery]);

  const topRowLeft = ['OB-042', 'OB-041', 'OB-040', 'OB-039', 'OB-038', 'OB-037', 'OB-036', 'OB-035', 'OB-034', 'OB-033', 'OB-032', 'OB-031', 'OB-030', 'OB-029', 'OB-028', 'OB-027'];
  const topRowRight = ['OB-026', 'OB-025', 'OB-024', 'OB-023', 'OB-022', 'OB-021', 'OB-020', 'OB-019', 'OB-018', 'OB-017', 'OB-016', 'OB-015', 'OB-014'];
  const farLeftVertical = ['OB-043', 'OB-044'];
  const middleRowLeft = ['OB-045', 'OB-046', 'OB-047', 'OB-048', 'OB-049', 'OB-050', 'OB-051', 'OB-052', 'OB-053', 'OB-054', 'OB-055', 'OB-056', 'OB-057', 'OB-058', 'OB-059', 'OB-060', 'OB-061', 'OB-062'];
  const middleRowRight = ['OB-013', 'OB-012', 'OB-011', 'OB-010', 'OB-009', 'OB-008', 'OB-007', 'OB-006', 'OB-005', 'OB-004', 'OB-003', 'OB-002', 'OB-001'];
  const mezzanineSlots = ['UM-010', 'UM-009', 'UM-008', 'UM-007', 'UM-006', 'UM-005', 'UM-004', 'UM-003', 'UM-002', 'UM-001'];
  const inboundSlots = ['IN-001', 'IN-002', 'IN-003', 'IN-004', 'IN-005', 'IN-006', 'IN-007', 'IN-008', 'IN-009', 'IN-010'];

  // Component to draw the line
  const SearchLine = () => {
    const [points, setPoints] = useState<{ x: number, y: number }[] | null>(null);

    useEffect(() => {
      if (!searchedVehicle || !searchedVehicle.stagingId) {
        setPoints(null);
        return;
      }
      
      const updateCoords = () => {
        const targetId = `slot-${searchedVehicle.stagingId}`;
        const targetEl = document.getElementById(targetId);
        const dockEl = dockRef.current;
        const containerEl = containerRef.current;

        if (!targetEl || !dockEl || !containerEl) return;

        const containerRect = containerEl.getBoundingClientRect();
        const dockRect = dockEl.getBoundingClientRect();
        const targetRect = targetEl.getBoundingClientRect();

        // Start at DOCK bottom center
        const x1 = dockRect.left + dockRect.width / 2 - containerRect.left;
        const y1 = dockRect.bottom - containerRect.top;

        // Target slot center
        const xTarget = targetRect.left + targetRect.width / 2 - containerRect.left;
        
        const isTopRow = topRowLeft.includes(searchedVehicle.stagingId!) || topRowRight.includes(searchedVehicle.stagingId!) || searchedVehicle.stagingId === 'OB-043';
        const isMiddleRow = middleRowLeft.includes(searchedVehicle.stagingId!) || middleRowRight.includes(searchedVehicle.stagingId!) || searchedVehicle.stagingId === 'OB-044';
        const isBottomRow = mezzanineSlots.includes(searchedVehicle.stagingId!) || inboundSlots.includes(searchedVehicle.stagingId!);
        
        const yTarget = (isTopRow || searchedVehicle.stagingId === 'OB-043')
          ? targetRect.bottom - containerRect.top 
          : targetRect.top - containerRect.top;

        // Calculate street Y positions dynamically
        // Street 1 is between Top Row and Middle Row
        // Street 2 is between Middle Row and Bottom Row
        
        // Find a slot in each row to get their Y positions
        const topSlot = document.getElementById(`slot-${topRowLeft[0]}`)?.getBoundingClientRect();
        const middleSlot = document.getElementById(`slot-${middleRowLeft[0]}`)?.getBoundingClientRect();
        const bottomSlot = document.getElementById(`slot-${mezzanineSlots[0]}`)?.getBoundingClientRect();

        if (!topSlot || !middleSlot || !bottomSlot) return;

        const nav1Y = (topSlot.bottom + middleSlot.top) / 2 - containerRect.top;
        const nav2Y = (middleSlot.bottom + bottomSlot.top) / 2 - containerRect.top;
        
        // Start at DOCK
        const newPoints = [{ x: x1, y: y1 }];

        // 1. Drop to the navigation street closest to dock
        newPoints.push({ x: x1, y: nav1Y });

        if (isBottomRow) {
          // Pass through a corridor
          const corridorX = x1 + 100; // Move slightly right to clear stations if needed, or just stay on x1 if clear
          newPoints.push({ x: corridorX, y: nav1Y });
          newPoints.push({ x: corridorX, y: nav2Y });
          newPoints.push({ x: xTarget, y: nav2Y });
        } else {
          newPoints.push({ x: xTarget, y: nav1Y });
        }
        
        // Final vertical move to the target slot
        newPoints.push({ x: xTarget, y: yTarget });

        setPoints(newPoints);
      };

      updateCoords();
      
      const observer = new ResizeObserver(updateCoords);
      if (containerRef.current) observer.observe(containerRef.current);
      
      window.addEventListener('resize', updateCoords);
      return () => {
        window.removeEventListener('resize', updateCoords);
        observer.disconnect();
      };
    }, [searchedVehicle, scale]);

    if (!points || points.length < 2) return null;

    const pathData = `M ${points[0].x} ${points[0].y} ` + 
                     points.slice(1).map(p => `L ${p.x} ${p.y}`).join(' ');

    return (
      <svg className="absolute inset-0 pointer-events-none z-50 w-full h-full">
        <motion.path
          initial={{ pathLength: 0, opacity: 0 }}
          animate={{ 
            pathLength: 1, 
            opacity: 1,
            strokeDashoffset: [0, -24]
          }}
          transition={{
            pathLength: { duration: 1 },
            opacity: { duration: 0.5 },
            strokeDashoffset: { repeat: Infinity, ease: "linear", duration: 1 }
          }}
          d={pathData}
          fill="none"
          stroke="#ef4444" // Red as requested
          strokeWidth="6"
          strokeDasharray="12,12"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <motion.circle
          initial={{ scale: 0 }}
          animate={{ scale: 1 }}
          cx={points[points.length - 1].x}
          cy={points[points.length - 1].y}
          r="8"
          fill="#ef4444"
        />
      </svg>
    );
  };

  return (
    <motion.div 
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="p-6 h-full flex flex-col gap-4 bg-[#f8fafc] overflow-auto"
    >
      <div ref={containerRef} className="relative flex-1 bg-white rounded-[2rem] border-2 border-gray-50 p-4 shadow-2xl shadow-blue-900/5 flex flex-col gap-4 overflow-hidden">
        {/* Integrated Sub-header Toolbar */}
        <div className="flex items-center justify-between gap-4 bg-white p-2 px-4 rounded-2xl border border-gray-100 z-20 shadow-sm mb-1">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center shadow-lg shadow-blue-200">
              <LayoutDashboard className="w-5 h-5 text-white" />
            </div>
            <div>
              <h2 className="text-lg font-black text-blue-900 tracking-tight uppercase leading-none">Warehouse Layout</h2>
              <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest mt-1.5 leading-none">Real-time Staging & Routing</p>
            </div>
          </div>

          <div className="flex-1 max-w-[400px] relative">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4" />
            <input 
              type="text" 
              placeholder="Search Trip ID or Vehicle..."
              className="w-full pl-12 pr-4 py-2 bg-gray-50/50 border border-gray-200 rounded-xl text-xs font-bold focus:border-blue-500 focus:bg-white transition-all shadow-inner outline-none"
              value={searchQuery}
              onChange={(e) => setSearchQuery && setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button 
                onClick={() => setSearchQuery && setSearchQuery('')}
                className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-3 px-4 py-2 bg-gray-50/50 rounded-xl border border-gray-100 shadow-inner">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-wider">Planload:</span>
                <select 
                  value={planloadFilter}
                  onChange={(e) => setPlanloadFilter(e.target.value)}
                  className="bg-transparent text-[11px] font-black text-blue-600 outline-none cursor-pointer"
                >
                  {uniquePlanloads.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>
              <div className="w-px h-4 bg-gray-200 mx-1"></div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-wider">SUB:</span>
                <select 
                  value={subFilter}
                  onChange={(e) => setSubFilter(e.target.value)}
                  className="bg-transparent text-[11px] font-black text-blue-600 outline-none cursor-pointer"
                >
                  {uniqueSubs.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
            </div>
            
            <button 
              onClick={onExit}
              className="flex items-center gap-2 bg-gray-900 text-white px-6 py-2 rounded-xl font-black text-[10px] hover:bg-gray-800 transition-all shadow-lg shadow-gray-200 uppercase tracking-wider"
            >
              <LogOut className="w-3.5 h-3.5 rotate-180" />
              Exit
            </button>
          </div>
        </div>

        <SearchLine />
        
        <div className="flex-1 flex items-center justify-center overflow-hidden">
          <div 
            ref={layoutWrapperRef}
            style={{ 
              transform: `scale(${scale})`, 
              transformOrigin: 'center center',
              transition: 'transform 0.3s cubic-bezier(0.4, 0, 0.2, 1)'
            }}
            className="flex relative z-10 py-1 pr-10 gap-8 whitespace-nowrap"
          >
            {/* Far Left Vertical Block */}
            <div className="flex flex-col gap-[75px] pt-14 shrink-0">
              {farLeftVertical.map(id => {
                const vehicle = getVehicleAtStaging(id);
                return (
                  <StagingSlot 
                    key={id} 
                    id={id} 
                    vehicle={vehicle} 
                    isHighlighted={searchedVehicle?.stagingId === id}
                    isFiltered={isFilterActive && vehicle ? isVehicleFiltered(vehicle) : false}
                    isDimmed={isFilterActive && vehicle && !isVehicleFiltered(vehicle)}
                  />
                );
              })}
            </div>

            <div className="flex flex-col gap-16 justify-between shrink-0">
              {/* Top Row Section */}
              <div className="flex flex-col">
                <div className="flex items-center gap-10">
                  {/* Outbound Zone - Left */}
                  <div className="flex flex-col items-end gap-1">
                    <div className="bg-blue-600 text-white px-5 py-1 rounded-full font-black text-[9px] shadow-xl tracking-widest mb-1 self-center">
                      OUTBOUND ZONE - LEFT
                    </div>
                    <div className="flex gap-0.5">
                      {topRowLeft.map(id => {
                        const vehicle = getVehicleAtStaging(id);
                        return (
                          <StagingSlot 
                            key={id} 
                            id={id} 
                            vehicle={vehicle} 
                            isHighlighted={searchedVehicle?.stagingId === id}
                            isFiltered={isFilterActive && vehicle ? isVehicleFiltered(vehicle) : false}
                            isDimmed={isFilterActive && vehicle && !isVehicleFiltered(vehicle)}
                          />
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center gap-6">
                    <div ref={dockRef} className="bg-orange-500 text-white w-20 h-10 flex items-center justify-center font-black text-[10px] rounded-xl shadow-lg shadow-orange-200 border-2 border-orange-400 relative">
                      DOCK
                    </div>

                    <div className="bg-blue-900 text-white w-28 h-28 flex items-center justify-center font-black text-xs rounded-3xl shadow-2xl shadow-blue-200 border-4 border-blue-800 text-center px-3 z-10">
                      OUTBOUND STATION
                    </div>
                  </div>

                  {/* Outbound Zone - Right */}
                  <div className="flex flex-col items-center gap-1">
                    <div className="bg-blue-600 text-white px-5 py-1 rounded-full font-black text-[9px] shadow-xl tracking-widest mb-1">
                      OUTBOUND ZONE - RIGHT
                    </div>
                    <div className="flex gap-0.5">
                      {topRowRight.map(id => {
                        const vehicle = getVehicleAtStaging(id);
                        return (
                          <StagingSlot 
                            key={id} 
                            id={id} 
                            vehicle={vehicle} 
                            isHighlighted={searchedVehicle?.stagingId === id}
                            isFiltered={isFilterActive && vehicle ? isVehicleFiltered(vehicle) : false}
                            isDimmed={isFilterActive && vehicle && !isVehicleFiltered(vehicle)}
                          />
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* Middle Row Section */}
              <div className="flex items-center gap-10">
                <div className="flex gap-0.5">
                  {middleRowLeft.map(id => {
                    const vehicle = getVehicleAtStaging(id);
                    return (
                      <StagingSlot 
                        key={id} 
                        id={id} 
                        vehicle={vehicle} 
                        isHighlighted={searchedVehicle?.stagingId === id}
                        isFiltered={isFilterActive && vehicle ? isVehicleFiltered(vehicle) : false}
                        isDimmed={isFilterActive && vehicle && !isVehicleFiltered(vehicle)}
                      />
                    );
                  })}
                </div>

                <div className="bg-blue-900 text-white w-28 h-28 flex items-center justify-center font-black text-xs rounded-3xl shadow-2xl shadow-blue-200 border-4 border-blue-800 text-center px-3 mx-4 z-10">
                  PALLET ZONE
                </div>

                <div className="flex gap-0.5">
                  {middleRowRight.map(id => {
                    const vehicle = getVehicleAtStaging(id);
                    return (
                      <StagingSlot 
                        key={id} 
                        id={id} 
                        vehicle={vehicle} 
                        isHighlighted={searchedVehicle?.stagingId === id}
                        isFiltered={isFilterActive && vehicle ? isVehicleFiltered(vehicle) : false}
                        isDimmed={isFilterActive && vehicle && !isVehicleFiltered(vehicle)}
                      />
                    );
                  })}
                </div>
              </div>

              {/* Bottom Row Section */}
              <div className="flex items-center gap-32 pl-40">
                <div className="flex flex-col items-center gap-2">
                  <div className="flex gap-0.5">
                    {mezzanineSlots.map(id => {
                      const vehicle = getVehicleAtStaging(id);
                      return (
                        <StagingSlot 
                          key={id} 
                          id={id} 
                          vehicle={vehicle} 
                          isHighlighted={searchedVehicle?.stagingId === id}
                          isFiltered={isFilterActive && vehicle ? isVehicleFiltered(vehicle) : false}
                          isDimmed={isFilterActive && vehicle && !isVehicleFiltered(vehicle)}
                          labelPosition="top"
                        />
                      );
                    })}
                  </div>
                  <div className="bg-blue-600 text-white px-10 py-1 rounded-full font-black text-[9px] shadow-xl tracking-widest">
                    UNDER MEZZANINE
                  </div>
                </div>

                <div className="flex flex-col items-center gap-2">
                  <div className="flex gap-0.5">
                    {inboundSlots.map(id => {
                      const vehicle = getVehicleAtStaging(id);
                      return (
                        <StagingSlot 
                          key={id} 
                          id={id} 
                          vehicle={vehicle} 
                          isHighlighted={searchedVehicle?.stagingId === id}
                          isFiltered={isFilterActive && vehicle ? isVehicleFiltered(vehicle) : false}
                          isDimmed={isFilterActive && vehicle && !isVehicleFiltered(vehicle)}
                          labelPosition="top"
                        />
                      );
                    })}
                  </div>
                  <div className="bg-blue-600 text-white px-10 py-1 rounded-full font-black text-[9px] shadow-xl tracking-widest">
                    INBOUND ZONE
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </motion.div>
  );
}

function StagingSlot({ id, vehicle, isHighlighted, isFiltered, isDimmed, labelPosition = 'top' }: { id: string, vehicle?: Vehicle, isHighlighted?: boolean, isFiltered?: boolean, isDimmed?: boolean, labelPosition?: 'top' | 'bottom', key?: string }) {
  const statusClasses: Record<string, string> = {
    'Waiting': 'status-waiting',
    'Check In': 'status-checkin',
    'Invoice Receiving': 'status-invoice',
    'Checking': 'status-checking',
    'Handover': 'status-handover',
    'Check Out': 'status-checkout'
  };

  const statusColors: Record<string, { border: string, bg: string, text: string, ring: string, shadow: string }> = {
    'Waiting': { border: 'border-blue-500', bg: 'bg-blue-600', text: 'text-blue-700', ring: 'ring-blue-500/20', shadow: 'shadow-blue-200' },
    'Check In': { border: 'border-red-500', bg: 'bg-red-600', text: 'text-red-700', ring: 'ring-red-500/20', shadow: 'shadow-red-200' },
    'Invoice Receiving': { border: 'border-orange-500', bg: 'bg-orange-600', text: 'text-orange-700', ring: 'ring-orange-500/20', shadow: 'shadow-orange-200' },
    'Checking': { border: 'border-amber-500', bg: 'bg-amber-600', text: 'text-amber-700', ring: 'ring-amber-500/20', shadow: 'shadow-amber-200' },
    'Handover': { border: 'border-lime-500', bg: 'bg-lime-600', text: 'text-lime-700', ring: 'ring-lime-500/20', shadow: 'shadow-lime-200' },
    'Check Out': { border: 'border-emerald-500', bg: 'bg-emerald-600', text: 'text-emerald-700', ring: 'ring-emerald-500/20', shadow: 'shadow-emerald-200' }
  };

  const currentStatusColor = vehicle ? statusColors[vehicle.status] : statusColors['Waiting'];

  return (
    <div id={`slot-${id}`} className={cn("flex flex-col gap-0.5 transition-all duration-500", isDimmed && "opacity-50 grayscale-[0.3] scale-95")}>
      {labelPosition === 'top' && (
        <div className={cn(
          "w-[64px] h-[24px] flex items-center justify-center font-black text-[10px] rounded-md shadow-sm border transition-all",
          isHighlighted ? "bg-red-500 text-white border-red-600 scale-110 z-20" : 
          isFiltered ? `${currentStatusColor.bg} text-white border-opacity-50 scale-105 z-10 shadow-lg ${currentStatusColor.shadow}` :
          "bg-yellow-400 text-blue-900 border-yellow-500/20"
        )}>
          {id}
        </div>
      )}
      <div className={cn(
        "w-[64px] h-[100px] rounded-lg border-2 transition-all flex flex-col items-center justify-center gap-0.5 p-1 relative overflow-hidden",
        vehicle ? statusClasses[vehicle.status] : "bg-gray-50/50 border-gray-100/50",
        isHighlighted && "border-red-500 shadow-[0_0_15px_rgba(239,68,68,0.3)] scale-110 z-20 ring-4 ring-red-500/20",
        isFiltered && `${currentStatusColor.border} shadow-lg scale-105 z-10 ring-4 ${currentStatusColor.ring}`
      )}>
        {/* Running Border Effect for Filtered Slots */}
        {isFiltered && (
          <motion.div 
            className="absolute inset-0 pointer-events-none z-0"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
          >
            <motion.div 
              className={cn("absolute inset-[-2px] border-[3px] rounded-lg", currentStatusColor.border)}
              animate={{ 
                opacity: [0.4, 1, 0.4],
                scale: [1, 1.02, 1]
              }}
              transition={{ 
                duration: 2, 
                repeat: Infinity, 
                ease: "easeInOut" 
              }}
            />
          </motion.div>
        )}

        {vehicle ? (
          <>
            <div className={cn(
              "w-full h-[38px] flex flex-col items-center justify-center rounded-md text-center shadow-sm relative z-10 p-0.5 break-all",
              isHighlighted ? "bg-red-600 text-white" : 
              isFiltered ? `${currentStatusColor.bg} text-white` :
              "bg-white/80 text-gray-900"
            )}>
              <span className="text-[9px] font-black leading-tight">{vehicle.tripId}</span>
              <span className="text-[7px] font-bold opacity-70 leading-none mt-0.5">{vehicle.tripNumber}</span>
            </div>
            
            {/* Planload Display */}
            <div className="mt-auto mb-0.5 w-full px-0.5 text-center relative z-10">
               <p className={cn("font-black uppercase leading-none mb-[2px] text-[7px] tracking-tighter", 
                isHighlighted || isFiltered ? "text-blue-900" : "text-gray-400"
              )}>Planload</p>
              <div className={cn(
                "mx-auto py-0.5 rounded-md border flex items-center justify-center w-full h-8 shadow-sm transition-colors",
                isHighlighted ? "bg-red-600 border-red-700" : 
                isFiltered ? `${currentStatusColor.bg} border-white/20` :
                "bg-white/50 border-gray-200/50"
              )}>
                <span className={cn("font-black leading-tight text-[14px] tracking-tight", 
                  isHighlighted || isFiltered ? "text-white" : "text-gray-700"
                )}>
                  {formatPlanLoad(vehicle.planLoad)}
                </span>
              </div>
            </div>
            <div className="absolute bottom-1 right-1 z-10">
              <div className={cn("w-1 h-1 rounded-full animate-pulse", 
                isHighlighted ? "bg-red-500" : 
                isFiltered ? "bg-white" :
                "bg-blue-500"
              )}></div>
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center opacity-5">
            <Truck className="w-5 h-5 text-gray-400" />
          </div>
        )}
      </div>
      {labelPosition === 'bottom' && (
        <div className={cn(
          "w-[64px] h-[24px] flex items-center justify-center font-black text-[10px] rounded-md shadow-sm border transition-all mt-0.5",
          isHighlighted ? "bg-red-500 text-white border-red-600 scale-110 z-20" : 
          isFiltered ? `${currentStatusColor.bg} text-white border-opacity-50 scale-105 z-10 shadow-lg ${currentStatusColor.shadow}` :
          "bg-yellow-400 text-blue-900 border-yellow-500/20"
        )}>
          {id}
        </div>
      )}
    </div>
  );
}

function UploadHistoryModal({ isOpen, onClose, history, onDelete, onArchive }: { isOpen: boolean, onClose: () => void, history: any[], onDelete: (id: string) => void, onArchive: (id: string) => void }) {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-md p-4">
      <motion.div 
        initial={{ opacity: 0, scale: 0.9, y: 40 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="bg-white rounded-[3rem] shadow-2xl w-full max-w-4xl overflow-hidden border border-gray-100"
      >
        <div className="p-8 flex items-center justify-between border-b border-gray-100 bg-gray-50/50">
          <div className="flex items-center gap-4">
            <div className="bg-blue-600 p-3 rounded-2xl shadow-lg shadow-blue-200">
              <History className="w-6 h-6 text-white" />
            </div>
            <div>
              <h2 className="text-2xl font-black text-gray-900 tracking-tight leading-none">Upload History</h2>
              <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mt-1.5">Track and manage your Excel imports</p>
            </div>
          </div>
          <button onClick={onClose} className="p-3 hover:bg-gray-100 rounded-2xl transition-all">
            <X className="w-6 h-6 text-gray-400" />
          </button>
        </div>

        <div className="p-8 max-h-[60vh] overflow-y-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="text-[10px] font-black text-gray-400 uppercase tracking-widest border-b border-gray-100">
                <th className="pb-4">File Name</th>
                <th className="pb-4">Plan Date</th>
                <th className="pb-4">Uploaded At</th>
                <th className="pb-4">Rows</th>
                <th className="pb-4">Status</th>
                <th className="pb-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {history.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-gray-400 font-bold">No upload history found</td>
                </tr>
              ) : (
                history.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime()).map((h) => (
                  <tr key={h.id} className="text-base font-bold hover:bg-gray-50/50 transition-colors">
                    <td className="py-4 text-blue-900">{h.fileName}</td>
                    <td className="py-4 text-gray-500">{h.planDate}</td>
                    <td className="py-4 text-gray-400">{format(parseISO(h.uploadedAt), 'yyyy/MM/dd HH:mm')}</td>
                    <td className="py-4 text-gray-900">{h.rowCount}</td>
                    <td className="py-4">
                      <span className={cn(
                        "px-2 py-1 rounded-lg text-[10px] font-black uppercase",
                        h.status === 'Completed' ? "bg-emerald-50 text-emerald-600" : 
                        h.status === 'Archived' ? "bg-blue-50 text-blue-600" : "bg-red-50 text-red-600"
                      )}>
                        {h.status}
                      </span>
                    </td>
                    <td className="py-4 text-right">
                      <div className="flex items-center justify-end gap-2">
                        {h.status !== 'Archived' && (
                          <button 
                            onClick={() => onArchive(h.id)}
                            className="p-2 text-blue-400 hover:bg-blue-50 rounded-xl transition-all"
                            title="Archive record"
                          >
                            <Archive className="w-4 h-4" />
                          </button>
                        )}
                        <button 
                          onClick={() => onDelete(h.id)}
                          className="p-2 text-red-400 hover:bg-red-50 rounded-xl transition-all"
                          title="Delete record"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="p-8 bg-gray-50/50 border-t border-gray-100 flex justify-end">
          <button 
            onClick={onClose}
            className="px-10 py-4 bg-blue-600 text-white rounded-2xl font-black shadow-xl shadow-blue-200 hover:bg-blue-700 transition-all active:scale-95 uppercase tracking-widest text-sm"
          >
            Close
          </button>
        </div>
      </motion.div>
    </div>
  );
}

function ArchiveHistoryModal({ isOpen, onClose, history, onRestoreClick }: { isOpen: boolean, onClose: () => void, history: any[], onRestoreClick: (item: any) => void }) {
  const [searchTerm, setSearchTerm] = React.useState('');

  if (!isOpen) return null;

  const filteredHistory = history.filter(h => 
    (h.fileName || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
    (h.planDate || '').toLowerCase().includes(searchTerm.toLowerCase())
  );

  const handleExportArchive = () => {
    const groupedData: Record<string, any[]> = {};
    
    filteredHistory.forEach(h => {
      h.data.forEach((v: any) => {
        const pDate = v.planDate || "Unknown_Date";
        if (!groupedData[pDate]) {
          groupedData[pDate] = [];
        }
        groupedData[pDate].push({
          "ARCHIVE_FILE": h.fileName || 'Archived Data',
          "ARCHIVED_AT": h.archivedAt ? format(parseISO(h.archivedAt), 'yyyy/MM/dd HH:mm') : "",
          "SEQ": groupedData[pDate].length + 1,
          "TRIP_ID": v.tripId || "",
          "TRIP_NUMBER": v.tripNumber || "",
          "DRIVER_NAME": v.driverName || "",
          "PHONE_NUMBER": v.driverPhone || "",
          "VEHICLE_NUMBER": v.vehicleNumber || "",
          "SUB": v.sub || "",
          "PLANDATE": v.planDate || "",
          "PLANLOAD": v.planLoad || "",
          "QUEUE_NUMBER": v.queueNumber || "",
          "STATUS": v.status || "",
          "STAGING_ID (OB)": v.stagingId || "",
          "CHECK_IN": v.checkIn ? format(parseISO(v.checkIn), 'yyyy/MM/dd HH:mm') : "",
          "INVOICE_COMPLETED": v.invoiceTime ? format(parseISO(v.invoiceTime), 'yyyy/MM/dd HH:mm') : "",
          "INVOICE_RECEIVING": v.invoiceReceiving ? format(parseISO(v.invoiceReceiving), 'yyyy/MM/dd HH:mm') : "",
          "CHECKING": v.checking ? format(parseISO(v.checking), 'yyyy/MM/dd HH:mm') : "",
          "HANDOVER": v.handover ? format(parseISO(v.handover), 'yyyy/MM/dd HH:mm') : "",
          "CHECK_OUT": v.checkOut ? format(parseISO(v.checkOut), 'yyyy/MM/dd HH:mm') : "",
          "TAT": v.tat || "",
          "PERCENTAGE": v.percentage || 0
        });
      });
    });

    const workbook = XLSX.utils.book_new();
    
    Object.keys(groupedData).forEach(pDate => {
      const worksheet = XLSX.utils.json_to_sheet(groupedData[pDate]);
      const safeSheetName = pDate.replace(/[\/\\\?\*\:\[\]]/g, '-').substring(0, 31);
      XLSX.utils.book_append_sheet(workbook, worksheet, safeSheetName || "Unknown");
    });
    
    if (Object.keys(groupedData).length === 0) {
      const emptyWorksheet = XLSX.utils.json_to_sheet([]);
      XLSX.utils.book_append_sheet(workbook, emptyWorksheet, "Archived Vehicles");
    }
    
    XLSX.writeFile(workbook, "archived_vehicles_export.xlsx");
  };

  const handleExportSingleArchive = (h: any) => {
    const exportData = h.data.map((v: any, index: number) => ({
      "ARCHIVE_FILE": h.fileName || 'Archived Data',
      "ARCHIVED_AT": h.archivedAt ? format(parseISO(h.archivedAt), 'yyyy/MM/dd HH:mm') : "",
      "SEQ": index + 1,
      "TRIP_ID": v.tripId || "",
      "TRIP_NUMBER": v.tripNumber || "",
      "DRIVER_NAME": v.driverName || "",
      "PHONE_NUMBER": v.driverPhone || "",
      "VEHICLE_NUMBER": v.vehicleNumber || "",
      "SUB": v.sub || "",
      "PLANDATE": v.planDate || "",
      "PLANLOAD": v.planLoad || "",
      "QUEUE_NUMBER": v.queueNumber || "",
      "STATUS": v.status || "",
      "STAGING_ID (OB)": v.stagingId || "",
      "CHECK_IN": v.checkIn ? format(parseISO(v.checkIn), 'yyyy/MM/dd HH:mm') : "",
      "INVOICE_COMPLETED": v.invoiceTime ? format(parseISO(v.invoiceTime), 'yyyy/MM/dd HH:mm') : "",
      "INVOICE_RECEIVING": v.invoiceReceiving ? format(parseISO(v.invoiceReceiving), 'yyyy/MM/dd HH:mm') : "",
      "CHECKING": v.checking ? format(parseISO(v.checking), 'yyyy/MM/dd HH:mm') : "",
      "HANDOVER": v.handover ? format(parseISO(v.handover), 'yyyy/MM/dd HH:mm') : "",
      "CHECK_OUT": v.checkOut ? format(parseISO(v.checkOut), 'yyyy/MM/dd HH:mm') : "",
      "TAT": v.tat || "",
      "PERCENTAGE": v.percentage || 0
    }));

    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    const safeSheetName = (h.planDate || "Unknown").replace(/[\/\\\?\*\:\[\]]/g, '-').substring(0, 31);
    XLSX.utils.book_append_sheet(workbook, worksheet, safeSheetName);
    
    XLSX.writeFile(workbook, `archived_${h.fileName || 'data'}.xlsx`);
  };

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-md p-4">
      <motion.div 
        initial={{ opacity: 0, scale: 0.9, y: 40 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="bg-white rounded-[3rem] shadow-2xl w-full max-w-5xl overflow-hidden border border-gray-100"
      >
        <div className="p-8 flex items-center justify-between border-b border-gray-100 bg-gray-50/50">
          <div className="flex items-center gap-4">
            <div className="bg-blue-600 p-3 rounded-2xl shadow-lg shadow-blue-200">
              <History className="w-6 h-6 text-white" />
            </div>
            <div>
              <h2 className="text-2xl font-black text-gray-900 tracking-tight leading-none">Archive History</h2>
              <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mt-1.5">View previously archived records</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4" />
              <input 
                type="text" 
                placeholder="Search..."
                className="pl-10 pr-4 py-2 bg-gray-50 border border-gray-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            <button onClick={handleExportArchive} className="flex items-center gap-2 px-4 py-2 bg-emerald-600 text-white rounded-xl font-black text-xs uppercase tracking-widest hover:bg-emerald-700">
              <Download className="w-4 h-4" /> Export ({filteredHistory.length})
            </button>
            <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-xl transition-all">
              <X className="w-6 h-6 text-gray-400" />
            </button>
          </div>
        </div>

        <div className="p-8 max-h-[60vh] overflow-y-auto">
          <div className="space-y-4">
            {filteredHistory.length === 0 ? (
              <div className="py-12 text-center text-gray-400 font-bold">No archived records found</div>
            ) : (
              filteredHistory.sort((a, b) => new Date(b.archivedAt).getTime() - new Date(a.archivedAt).getTime()).map((h) => (
                <div key={h.uploadId} className="flex items-center gap-4 bg-gray-50 p-4 rounded-2xl border border-gray-100 hover:border-blue-200 transition-all">
                  <div className="bg-white p-3 rounded-xl border border-gray-200">
                    <Archive className="w-5 h-5 text-gray-400" />
                  </div>
                  <div className="flex-1">
                    <p className="text-sm font-black text-blue-900">{h.fileName || 'Archived Data'}</p>
                    <div className="flex items-center gap-4 mt-1 text-xs text-gray-500">
                      <span className="flex items-center gap-1"><Calendar className="w-3 h-3" /> {h.planDate}</span>
                      <span className="flex items-center gap-1"><Clock className="w-3 h-3" /> Archived: {format(parseISO(h.archivedAt), 'M/d/yyyy')}</span>
                      <span className="flex items-center gap-1"><Package className="w-3 h-3" /> {h.data?.length || 0} items</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button 
                      onClick={() => handleExportSingleArchive(h)}
                      className="flex items-center gap-1 px-4 py-2 rounded-xl text-xs font-black uppercase bg-emerald-50 text-emerald-600 hover:bg-emerald-100 transition-all"
                    >
                      <Download className="w-4 h-4" /> Export
                    </button>
                    <button 
                      onClick={() => onRestoreClick(h)}
                      className="px-4 py-2 rounded-xl text-xs font-black uppercase bg-blue-600 text-white hover:bg-blue-700 transition-all shadow-md shadow-blue-200"
                    >
                      Restore
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </motion.div>
    </div>
  );
}



function RestoreTripsModal({ isOpen, onClose, archiveItem, onRestore }: { isOpen: boolean, onClose: () => void, archiveItem: any, onRestore: (vehicleIds: string[]) => void }) {
  const [selectedTrips, setSelectedTrips] = React.useState<string[]>([]);

  React.useEffect(() => {
    if (isOpen) {
      setSelectedTrips([]);
    }
  }, [isOpen]);

  const allTripIds = archiveItem?.data.map((v: any) => v.id) || [];
  const isAllSelected = selectedTrips.length === allTripIds.length && allTripIds.length > 0;

  const toggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedTrips([]);
    } else {
      setSelectedTrips(allTripIds);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60 backdrop-blur-md p-4">
      <motion.div 
        initial={{ opacity: 0, scale: 0.9, y: 40 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="bg-white rounded-[3rem] shadow-2xl w-full max-w-2xl overflow-hidden border border-gray-100"
      >
        <div className="p-8 border-b border-gray-100 bg-gray-50/50 flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-black text-gray-900">Restore Trips</h2>
            <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mt-1.5">Select trips to restore to active status</p>
          </div>
          <button 
            onClick={toggleSelectAll}
            className="px-4 py-2 bg-white border border-gray-200 text-blue-600 rounded-xl font-black text-xs uppercase tracking-widest hover:bg-blue-50 transition-all"
          >
            {isAllSelected ? 'Deselect All' : 'Select All'}
          </button>
        </div>
        <div className="p-8 max-h-[50vh] overflow-y-auto">
          <div className="space-y-4">
            {archiveItem?.data.map((v: any, idx: number) => (
              <div key={idx} className="flex items-center gap-4 bg-gray-50 p-4 rounded-2xl border border-gray-100">
                <input 
                  type="checkbox" 
                  checked={selectedTrips.includes(v.id)}
                  onChange={(e) => {
                    if (e.target.checked) {
                      setSelectedTrips([...selectedTrips, v.id]);
                    } else {
                      setSelectedTrips(selectedTrips.filter(id => id !== v.id));
                    }
                  }}
                  className="w-5 h-5 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                <div className="flex-1">
                  <p className="text-sm font-black text-blue-900">Trip: {v.tripNumber}</p>
                  <p className="text-xs text-gray-500">Vehicle: {v.vehicleNumber}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="p-8 bg-gray-50/50 border-t border-gray-100 flex justify-end gap-4">
          <button onClick={onClose} className="px-6 py-3 bg-gray-200 text-gray-700 rounded-2xl font-black text-xs uppercase tracking-widest hover:bg-gray-300 transition-all">Cancel</button>
          <button 
            onClick={() => onRestore(selectedTrips)}
            className="px-6 py-3 bg-blue-600 text-white rounded-2xl font-black text-xs uppercase tracking-widest hover:bg-blue-700 transition-all"
          >
            Restore Selected
          </button>
        </div>
      </motion.div>
    </div>
  );
}

function DriverView({ vehicles, user, setView, onUpdateStatus }: any) {
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [message, setMessage] = useState<{ type: 'success' | 'error', text: string } | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  const canGoBack = user && !user.isAnonymous;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vehicleNumber || !phoneNumber) {
      setMessage({ type: 'error', text: 'กรุณากรอกข้อมูลให้ครบถ้วน' });
      return;
    }

    setIsProcessing(true);
    setMessage(null);

    try {
      // Find active vehicle (not checked out)
      const cleanedVNum = vehicleNumber.replace(/[\s-]/g, '').toUpperCase();
      const cleanedPhone = phoneNumber.replace(/[\s-]/g, '').replace(/\D/g, '');
      
      const foundVehicle = vehicles.find(v => {
        const vNum = (v.vehicleNumber || '').replace(/[\s-]/g, '').toUpperCase();
        const vPhone = (v.driverPhone || '').replace(/[\s-]/g, '').replace(/\D/g, '');
        // Match full or last 4 digits
        const phoneMatches = cleanedPhone.length >= 4 
          ? vPhone.endsWith(cleanedPhone) 
          : vPhone === cleanedPhone;
          
        return vNum === cleanedVNum && phoneMatches && v.status !== 'Check Out';
      });

      if (!foundVehicle) {
        setMessage({ type: 'error', text: 'ไม่พบข้อมูลรถในระบบ หรือเบอร์โทรศัพท์ไม่ถูกต้อง' });
        setIsProcessing(false);
        return;
      }

      // Check current status and determine action
      if (foundVehicle.status === 'Waiting') {
        await onUpdateStatus(foundVehicle.id, 'Waiting');
        setMessage({ type: 'success', text: 'Check-In สำเร็จ! กรุณารอเรียกคิว' });
      } else if (foundVehicle.status === 'Handover') {
        await onUpdateStatus(foundVehicle.id, 'Handover');
        setMessage({ type: 'success', text: 'Check-Out สำเร็จ! เดินทางปลอดภัย' });
      } else {
        setMessage({ type: 'error', text: `สถานะปัจจุบัน: ${foundVehicle.status}. กรุณาติดต่อเจ้าหน้าที่เพื่อดำเนินการขั้นต่อไป` });
      }
      
      setVehicleNumber('');
      setPhoneNumber('');

    } catch (error) {
      console.error('Driver action failed:', error);
      setMessage({ type: 'error', text: 'เกิดข้อผิดพลาด กรุณาลองใหม่อีกครั้ง' });
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <motion.div 
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="min-h-screen bg-blue-900 flex flex-col p-6 items-center justify-center overflow-auto"
    >
      <div className="w-full max-w-md bg-white rounded-[3rem] p-8 shadow-2xl my-8">
        <div className="flex flex-col items-center mb-8">
          <div className="bg-blue-600 p-4 rounded-3xl mb-4 shadow-xl shadow-blue-100">
            <Truck className="w-10 h-10 text-white" />
          </div>
          <h2 className="text-3xl font-black text-blue-900 tracking-tight text-center uppercase">Driver Self-Service</h2>
          <p className="text-gray-400 font-bold text-center mt-2">กรุณาระบุข้อมูลเพื่อ Check-In / Check-Out</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          <div className="relative group">
            <label className="block text-xs font-black text-gray-400 uppercase tracking-widest mb-2 px-2 transition-colors group-focus-within:text-blue-600">ทะเบียนรถ (Vehicle Plate)</label>
            <div className="relative">
              <Truck className="absolute left-6 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-300 group-focus-within:text-blue-500 transition-colors" />
              <input 
                type="text" 
                placeholder="ตัวอย่าง: 1กข1234"
                className="w-full pl-16 pr-6 py-5 bg-gray-50 border border-gray-100 rounded-[2rem] text-xl font-black text-blue-900 focus:bg-white focus:border-blue-500 focus:ring-4 focus:ring-blue-100 outline-none transition-all placeholder:text-gray-300 uppercase"
                value={vehicleNumber}
                onChange={(e) => setVehicleNumber(e.target.value)}
                disabled={isProcessing}
              />
            </div>
          </div>

          <div className="relative group">
            <label className="block text-xs font-black text-gray-400 uppercase tracking-widest mb-2 px-2 transition-colors group-focus-within:text-blue-600">เบอร์โทรศัพท์ (Phone Number)</label>
            <div className="relative">
              <Phone className="absolute left-6 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-300 group-focus-within:text-blue-500 transition-colors" />
              <input 
                type="tel" 
                placeholder="รหัส 4 ตัวท้าย หรือ เบอร์เต็ม"
                className="w-full pl-16 pr-6 py-5 bg-gray-50 border border-gray-100 rounded-[2rem] text-xl font-black text-blue-900 focus:bg-white focus:border-blue-500 focus:ring-4 focus:ring-blue-100 outline-none transition-all placeholder:text-gray-300"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                disabled={isProcessing}
              />
            </div>
          </div>

          <AnimatePresence>
            {message && (
              <motion.div 
                initial={{ opacity: 0, scale: 0.95, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: -10 }}
                className={cn(
                  "p-5 rounded-[2rem] flex items-center gap-4 text-sm font-bold shadow-sm border",
                  message.type === 'success' ? "bg-emerald-50 text-emerald-700 border-emerald-100" : "bg-red-50 text-red-700 border-red-100"
                )}
              >
                <div className={cn(
                  "p-2 rounded-xl shrink-0",
                  message.type === 'success' ? "bg-emerald-600 shadow-lg shadow-emerald-200" : "bg-red-600 shadow-lg shadow-red-200"
                )}>
                  {message.type === 'success' ? <CheckCircle className="w-5 h-5 text-white" /> : <AlertCircle className="w-5 h-5 text-white" />}
                </div>
                <p className="leading-tight">{message.text}</p>
              </motion.div>
            )}
          </AnimatePresence>

          <button 
            type="submit"
            disabled={isProcessing}
            className={cn(
              "w-full py-6 rounded-[2.5rem] font-black text-xl shadow-2xl uppercase tracking-[0.2em] transition-all active:scale-95 flex items-center justify-center gap-4 border-2 border-transparent",
              isProcessing 
                ? "bg-gray-100 text-gray-400 cursor-not-allowed" 
                : "bg-blue-600 text-white hover:bg-blue-700 shadow-blue-200 hover:shadow-blue-300 active:shadow-inner"
            )}
          >
            {isProcessing ? (
              <RefreshCw className="w-7 h-7 animate-spin" />
            ) : (
              <>
                <Truck className="w-7 h-7" />
                ยืนยันข้อมูล
              </>
            )}
          </button>
        </form>

        <div className="mt-12 flex flex-col items-center gap-6">
          <div className="h-px w-24 bg-gray-100"></div>
          <div className="text-center">
            <p className="text-[11px] font-black text-gray-300 uppercase tracking-[0.3em] leading-relaxed">
              CP AXTRA MAKRO CJ LOGISTICS
            </p>
            <p className="text-[9px] font-bold text-gray-200 uppercase tracking-widest mt-2">
              Vehicle Tracking System v2.0
            </p>
          </div>
          
          {canGoBack && (
            <button 
              onClick={() => setView('Operations')}
              className="mt-4 flex items-center gap-2 text-blue-400 hover:text-blue-300 font-bold text-sm transition-colors"
            >
              <LayoutDashboard className="w-4 h-4" />
              กลับหน้าหน้าหลัก (Staff Only)
            </button>
          )}
        </div>
      </div>
    </motion.div>
  );
}

