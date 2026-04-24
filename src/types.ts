export type VehicleStatus = 'Waiting' | 'Check In' | 'Invoice Receiving' | 'Checking' | 'Handover' | 'Check Out';

export interface Vehicle {
  id: string;
  seq?: number;
  tripId?: string;
  queueNumber: number;
  vehicleNumber: string;
  driverName: string;
  driverPhone: string;
  tripNumber: string;
  tripDetail: string;
  sub: string;
  planLoad: string;
  planDate: string;
  status: VehicleStatus;
  checkIn: string | null;
  invoiceReceiving: string | null;
  checking: string | null;
  handover: string | null;
  checkOut: string | null;
  tat: string | null;
  percentage: number;
  isInvoiceCompleted: boolean;
  invoiceTime: string | null;
  stagingId?: string;
  lastUpdated: string;
}

export interface DailyStats {
  total: number;
  waiting: number;
  checkIn: number;
  invoiceReceiving: number;
  checking: number;
  handover: number;
  checkOut: number;
}
