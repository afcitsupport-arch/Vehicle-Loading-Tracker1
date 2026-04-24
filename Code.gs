/**
 * Google Apps Script (Code.gs)
 * 
 * Instructions:
 * 1. Create a Google Sheet with the specified columns.
 * 2. Open Extensions > Apps Script.
 * 3. Paste this code into Code.gs.
 * 4. Deploy as a Web App (Execute as: Me, Who has access: Anyone).
 */

const SHEET_NAME = 'Sheet1';

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index');
}

function getVehicles() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  const rows = data.slice(1);
  
  return rows.map((row, index) => {
    const obj = {};
    headers.forEach((header, i) => {
      obj[header] = row[i];
    });
    obj.rowIndex = index + 2; // 1-based index + header
    return obj;
  });
}

function updateStatus(rowIndex, status, timestampColumn, percentage) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
  const timestamp = new Date().toLocaleString('th-TH');
  
  // Update Status
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const statusCol = headers.indexOf('Status') + 1;
  const timestampCol = headers.indexOf(timestampColumn) + 1;
  const percentageCol = headers.indexOf('Percentage') + 1;
  
  sheet.getRange(rowIndex, statusCol).setValue(status);
  sheet.getRange(rowIndex, timestampCol).setValue(timestamp);
  sheet.getRange(rowIndex, percentageCol).setValue(percentage);
  
  if (status === 'Check Out') {
    calculateTotalTime(rowIndex, headers);
  }
  
  return { success: true, timestamp: timestamp };
}

function calculateTotalTime(rowIndex, headers) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
  const checkInCol = headers.indexOf('Check In') + 1;
  const checkOutCol = headers.indexOf('Check Out') + 1;
  const totalTimeCol = headers.indexOf('Total Time') + 1;
  
  const checkInStr = sheet.getRange(rowIndex, checkInCol).getValue();
  const checkOutStr = sheet.getRange(rowIndex, checkOutCol).getValue();
  
  if (checkInStr && checkOutStr) {
    // Simple calculation logic for GAS
    const checkIn = new Date(checkInStr);
    const checkOut = new Date(checkOutStr);
    const diff = checkOut - checkIn;
    const hours = Math.floor(diff / (1000 * 60 * 60));
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    sheet.getRange(rowIndex, totalTimeCol).setValue(`${hours}h ${minutes}m`);
  }
}
