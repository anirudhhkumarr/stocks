import { useState, useEffect } from 'react';
import { Briefcase } from 'lucide-react';
import StocksDashboard from './components/StocksDashboard';
import MFDashboard from './components/MFDashboard';
import SectorDashboard from './components/SectorDashboard';

function App() {
  const [activeTab, setActiveTab] = useState('stocks');
  const [mfCsvFile, setMfCsvFile] = useState(() => {
    try {
      const saved = localStorage.getItem('portfolio_mf_csv');
      return saved ? JSON.parse(saved) : null;
    } catch { return null; }
  });

  useEffect(() => {
    try {
      if (mfCsvFile) {
        localStorage.setItem('portfolio_mf_csv', JSON.stringify(mfCsvFile));
      } else {
        localStorage.removeItem('portfolio_mf_csv');
      }
    } catch { /* ignore quota errors */ }
  }, [mfCsvFile]);

  const handleMFCsvUpload = (fileData) => {
    if (fileData?.filename && typeof fileData.content === 'string') {
      setMfCsvFile(fileData);
    }
  };

  const handleMFCsvRemove = () => {
    setMfCsvFile(null);
  };

  return (
    <div className="app-container">
      <header className="main-header">
        <div className="logo">
          <Briefcase className="brand-icon" />
          <span className="brand-name">Portfolio Analytics</span>
        </div>

        <nav className="tab-nav">
          <button
            className={`tab-btn ${activeTab === 'stocks' ? 'active' : ''}`}
            onClick={() => setActiveTab('stocks')}
          >
            Stocks
          </button>
          <button
            className={`tab-btn ${activeTab === 'mfs' ? 'active' : ''}`}
            onClick={() => setActiveTab('mfs')}
          >
            Mutual Funds
          </button>
          <button
            className={`tab-btn ${activeTab === 'sectors' ? 'active' : ''}`}
            onClick={() => setActiveTab('sectors')}
          >
            Sector Analysis
          </button>
        </nav>
      </header>

      <main className="container">
        {activeTab === 'stocks' && (
          <StocksDashboard
            mfCsvFile={mfCsvFile}
            onMFCsvUpload={handleMFCsvUpload}
            onMFCsvRemove={handleMFCsvRemove}
          />
        )}
        {activeTab === 'mfs' && (
          <MFDashboard
            mfCsvFile={mfCsvFile}
            onMFCsvUpload={handleMFCsvUpload}
            onMFCsvRemove={handleMFCsvRemove}
          />
        )}
        {activeTab === 'sectors' && <SectorDashboard />}
      </main>
    </div>
  );
}

export default App;
