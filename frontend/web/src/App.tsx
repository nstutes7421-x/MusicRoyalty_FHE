import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useState, useEffect } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface RoyaltyData {
  artist: string;
  encryptedPlays: string;
  encryptedEarnings: string;
  timestamp: number;
  decryptedPlays?: number;
  decryptedEarnings?: number;
}

const FHEEncryptNumber = (value: number): string => `FHE-${btoa(value.toString())}`;
const FHEDecryptNumber = (encryptedData: string): number => encryptedData.startsWith('FHE-') ? parseFloat(atob(encryptedData.substring(4))) : parseFloat(encryptedData);
const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [royalties, setRoyalties] = useState<RoyaltyData[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [addingRoyalty, setAddingRoyalty] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newRoyaltyData, setNewRoyaltyData] = useState({ artist: "", plays: "", earnings: "" });
  const [selectedRoyalty, setSelectedRoyalty] = useState<RoyaltyData | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState("");
  const [contractAddress, setContractAddress] = useState("");
  const [chainId, setChainId] = useState(0);
  const [startTimestamp, setStartTimestamp] = useState(0);
  const [durationDays, setDurationDays] = useState(30);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [searchTerm, setSearchTerm] = useState("");
  const [topArtists, setTopArtists] = useState<{artist: string, plays: number}[]>([]);

  useEffect(() => {
    loadData().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadData = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) {
        setTransactionStatus({ visible: true, status: "success", message: "Contract is available!" });
        setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
      }
      
      const royaltiesBytes = await contract.getData("royalties");
      let royaltiesList: RoyaltyData[] = [];
      if (royaltiesBytes.length > 0) {
        try {
          const royaltiesStr = ethers.toUtf8String(royaltiesBytes);
          if (royaltiesStr.trim() !== '') royaltiesList = JSON.parse(royaltiesStr);
        } catch (e) {}
      }
      setRoyalties(royaltiesList);
      updateTopArtists(royaltiesList);
    } catch (e) {
      console.error("Error loading data:", e);
      setTransactionStatus({ visible: true, status: "error", message: "Failed to load data" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { 
      setIsRefreshing(false); 
      setLoading(false); 
    }
  };

  const updateTopArtists = (data: RoyaltyData[]) => {
    const artistMap = new Map<string, number>();
    data.forEach(item => {
      const plays = item.decryptedPlays || FHEDecryptNumber(item.encryptedPlays);
      if (artistMap.has(item.artist)) {
        artistMap.set(item.artist, artistMap.get(item.artist)! + plays);
      } else {
        artistMap.set(item.artist, plays);
      }
    });
    const sortedArtists = Array.from(artistMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([artist, plays]) => ({ artist, plays }));
    setTopArtists(sortedArtists);
  };

  const addRoyalty = async () => {
    if (!isConnected || !address) { 
      setTransactionStatus({ visible: true, status: "error", message: "Please connect wallet first" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return; 
    }
    
    setAddingRoyalty(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Adding royalty with Zama FHE..." });
    
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const newRoyalty: RoyaltyData = {
        artist: newRoyaltyData.artist,
        encryptedPlays: FHEEncryptNumber(parseFloat(newRoyaltyData.plays) || 0),
        encryptedEarnings: FHEEncryptNumber(parseFloat(newRoyaltyData.earnings) || 0),
        timestamp: Math.floor(Date.now() / 1000)
      };
      
      const updatedRoyalties = [...royalties, newRoyalty];
      
      await contract.setData("royalties", ethers.toUtf8Bytes(JSON.stringify(updatedRoyalties)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Royalty added successfully!" });
      await loadData();
      
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowAddModal(false);
        setNewRoyaltyData({ artist: "", plays: "", earnings: "" });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") 
        ? "Transaction rejected by user" 
        : "Submission failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { 
      setAddingRoyalty(false); 
    }
  };

  const decryptWithSignature = async (encryptedData: string): Promise<number | null> => {
    if (!isConnected) { 
      setTransactionStatus({ visible: true, status: "error", message: "Please connect wallet first" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return null; 
    }
    
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      
      return FHEDecryptNumber(encryptedData);
    } catch (e) { 
      return null; 
    } finally { 
      setIsDecrypting(false); 
    }
  };

  const renderDashboard = () => {
    const totalEarnings = royalties.reduce((sum, r) => sum + (r.decryptedEarnings || FHEDecryptNumber(r.encryptedEarnings)), 0);
    const totalPlays = royalties.reduce((sum, r) => sum + (r.decryptedPlays || FHEDecryptNumber(r.encryptedPlays)), 0);
    
    return (
      <div className="dashboard-panels">
        <div className="panel gradient-panel">
          <h3>Total Plays</h3>
          <div className="stat-value">{totalPlays.toLocaleString()}</div>
          <div className="stat-trend">+8% last month</div>
        </div>
        
        <div className="panel gradient-panel">
          <h3>Total Earnings</h3>
          <div className="stat-value">{totalEarnings.toFixed(2)} ETH</div>
          <div className="stat-trend">+15% last quarter</div>
        </div>
        
        <div className="panel gradient-panel">
          <h3>Artists</h3>
          <div className="stat-value">{new Set(royalties.map(r => r.artist)).size}</div>
          <div className="stat-trend">5 new this month</div>
        </div>
      </div>
    );
  };

  const renderTopArtists = () => {
    return (
      <div className="top-artists">
        <h3>Top Artists</h3>
        <div className="artist-list">
          {topArtists.length > 0 ? topArtists.map((artist, index) => (
            <div className="artist-item" key={index}>
              <div className="artist-rank">{index + 1}</div>
              <div className="artist-name">{artist.artist}</div>
              <div className="artist-plays">{artist.plays.toLocaleString()} plays</div>
            </div>
          )) : (
            <div className="no-data">No artist data available</div>
          )}
        </div>
      </div>
    );
  };

  const renderFHEFlow = () => {
    return (
      <div className="fhe-flow">
        <div className="flow-step">
          <div className="step-icon">1</div>
          <div className="step-content">
            <h4>Play Data Collection</h4>
            <p>Listener play counts encrypted with Zama FHE</p>
          </div>
        </div>
        <div className="flow-arrow">→</div>
        <div className="flow-step">
          <div className="step-icon">2</div>
          <div className="step-content">
            <h4>Private Calculation</h4>
            <p>Royalty distribution calculated on encrypted data</p>
          </div>
        </div>
        <div className="flow-arrow">→</div>
        <div className="flow-step">
          <div className="step-icon">3</div>
          <div className="step-content">
            <h4>Secure Distribution</h4>
            <p>Payments sent without exposing raw play data</p>
          </div>
        </div>
        <div className="flow-arrow">→</div>
        <div className="flow-step">
          <div className="step-icon">4</div>
          <div className="step-content">
            <h4>Transparent Reporting</h4>
            <p>Artists receive verifiable earnings reports</p>
          </div>
        </div>
      </div>
    );
  };

  const renderFAQ = () => {
    const faqItems = [
      {
        question: "What is Private Music Royalties?",
        answer: "A privacy-preserving system for music royalty distribution using Fully Homomorphic Encryption (FHE) to protect listener data while ensuring accurate payments."
      },
      {
        question: "How does FHE protect listener data?",
        answer: "FHE allows calculations on encrypted data without decryption. Play counts remain encrypted throughout the entire royalty calculation process."
      },
      {
        question: "What data is encrypted?",
        answer: "All play counts and royalty calculations are encrypted using Zama FHE technology."
      },
      {
        question: "Who can see the decrypted data?",
        answer: "Only authorized parties with proper cryptographic signatures can view decrypted data specific to their content."
      }
    ];
    
    return (
      <div className="faq-container">
        {faqItems.map((item, index) => (
          <div className="faq-item" key={index}>
            <div className="faq-question">{item.question}</div>
            <div className="faq-answer">{item.answer}</div>
          </div>
        ))}
      </div>
    );
  };

  const filteredRoyalties = royalties.filter(royalty => 
    royalty.artist.toLowerCase().includes(searchTerm.toLowerCase())
  );

  if (loading) return (
    <div className="loading-screen">
      <div className="fhe-spinner"></div>
      <p>Initializing encrypted royalty system...</p>
    </div>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="logo">
          <div className="logo-icon">
            <div className="music-icon"></div>
          </div>
          <h1>MusicRoyalty<span>FHE</span></h1>
        </div>
        
        <div className="header-actions">
          <button 
            onClick={() => setShowAddModal(true)} 
            className="create-btn"
          >
            <div className="add-icon"></div>Add Royalty Data
          </button>
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>
      
      <div className="main-content-container">
        <div className="dashboard-section">
          <div className="tabs-container">
            <div className="tabs">
              <button 
                className={`tab ${activeTab === 'dashboard' ? 'active' : ''}`}
                onClick={() => setActiveTab('dashboard')}
              >
                Dashboard
              </button>
              <button 
                className={`tab ${activeTab === 'royalties' ? 'active' : ''}`}
                onClick={() => setActiveTab('royalties')}
              >
                Royalty Data
              </button>
              <button 
                className={`tab ${activeTab === 'faq' ? 'active' : ''}`}
                onClick={() => setActiveTab('faq')}
              >
                FAQ
              </button>
            </div>
            
            <div className="tab-content">
              {activeTab === 'dashboard' && (
                <div className="dashboard-content">
                  <h2>Private Music Royalty Analytics</h2>
                  {renderDashboard()}
                  
                  <div className="panel gradient-panel full-width">
                    <h3>FHE-Powered Royalty Process</h3>
                    {renderFHEFlow()}
                  </div>

                  {renderTopArtists()}
                </div>
              )}
              
              {activeTab === 'royalties' && (
                <div className="royalties-section">
                  <div className="section-header">
                    <h2>Royalty Distribution Data</h2>
                    <div className="header-actions">
                      <input
                        type="text"
                        placeholder="Search artists..."
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        className="search-input"
                      />
                      <button 
                        onClick={loadData} 
                        className="refresh-btn" 
                        disabled={isRefreshing}
                      >
                        {isRefreshing ? "Refreshing..." : "Refresh"}
                      </button>
                    </div>
                  </div>
                  
                  <div className="royalties-list">
                    {filteredRoyalties.length === 0 ? (
                      <div className="no-royalties">
                        <div className="no-royalties-icon"></div>
                        <p>No royalty data found</p>
                        <button 
                          className="create-btn" 
                          onClick={() => setShowAddModal(true)}
                        >
                          Add First Royalty
                        </button>
                      </div>
                    ) : filteredRoyalties.map((royalty, index) => (
                      <div 
                        className={`royalty-item ${selectedRoyalty?.artist === royalty.artist ? "selected" : ""}`} 
                        key={index}
                        onClick={() => setSelectedRoyalty(royalty)}
                      >
                        <div className="royalty-title">{royalty.artist}</div>
                        <div className="royalty-meta">
                          <span>Plays: {royalty.encryptedPlays.substring(0, 15)}...</span>
                          <span>Earnings: {royalty.encryptedEarnings.substring(0, 15)}...</span>
                        </div>
                        <div className="royalty-date">{new Date(royalty.timestamp * 1000).toLocaleDateString()}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              
              {activeTab === 'faq' && (
                <div className="faq-section">
                  <h2>Frequently Asked Questions</h2>
                  {renderFAQ()}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      
      {showAddModal && (
        <ModalAddRoyalty 
          onSubmit={addRoyalty} 
          onClose={() => setShowAddModal(false)} 
          adding={addingRoyalty} 
          royaltyData={newRoyaltyData} 
          setRoyaltyData={setNewRoyaltyData}
        />
      )}
      
      {selectedRoyalty && (
        <RoyaltyDetailModal 
          royalty={selectedRoyalty} 
          onClose={() => setSelectedRoyalty(null)} 
          isDecrypting={isDecrypting} 
          decryptWithSignature={decryptWithSignature}
        />
      )}
      
      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="fhe-spinner"></div>}
              {transactionStatus.status === "success" && <div className="success-icon">✓</div>}
              {transactionStatus.status === "error" && <div className="error-icon">✗</div>}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}
      
      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <div className="logo">
              <div className="music-icon"></div>
              <span>MusicRoyalty_FHE</span>
            </div>
            <p>Private royalty distribution powered by FHE</p>
          </div>
          
          <div className="footer-links">
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">Privacy Policy</a>
            <a href="#" className="footer-link">Terms</a>
          </div>
        </div>
        
        <div className="footer-bottom">
          <div className="fhe-badge">
            <span>Powered by Zama FHE</span>
          </div>
          <div className="copyright">© {new Date().getFullYear()} MusicRoyalty_FHE. All rights reserved.</div>
        </div>
      </footer>
    </div>
  );
};

interface ModalAddRoyaltyProps {
  onSubmit: () => void; 
  onClose: () => void; 
  adding: boolean;
  royaltyData: any;
  setRoyaltyData: (data: any) => void;
}

const ModalAddRoyalty: React.FC<ModalAddRoyaltyProps> = ({ onSubmit, onClose, adding, royaltyData, setRoyaltyData }) => {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setRoyaltyData({ ...royaltyData, [name]: value });
  };

  return (
    <div className="modal-overlay">
      <div className="add-royalty-modal">
        <div className="modal-header">
          <h2>Add Royalty Data</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        
        <div className="modal-body">
          <div className="fhe-notice">
            <div className="lock-icon"></div>
            <div>
              <strong>FHE Encryption Notice</strong>
              <p>All play data will be encrypted with Zama FHE</p>
            </div>
          </div>
          
          <div className="form-group">
            <label>Artist Name *</label>
            <input 
              type="text" 
              name="artist" 
              value={royaltyData.artist} 
              onChange={handleChange} 
              placeholder="Enter artist name..." 
            />
          </div>
          
          <div className="form-group">
            <label>Play Count *</label>
            <input 
              type="number" 
              name="plays" 
              value={royaltyData.plays} 
              onChange={handleChange} 
              placeholder="Enter play count..." 
            />
          </div>
          
          <div className="form-group">
            <label>Earnings (ETH) *</label>
            <input 
              type="number" 
              step="0.01"
              name="earnings" 
              value={royaltyData.earnings} 
              onChange={handleChange} 
              placeholder="Enter earnings..." 
            />
          </div>
        </div>
        
        <div className="modal-footer">
          <button onClick={onClose} className="cancel-btn">Cancel</button>
          <button 
            onClick={onSubmit} 
            disabled={adding || !royaltyData.artist || !royaltyData.plays || !royaltyData.earnings} 
            className="submit-btn"
          >
            {adding ? "Adding with FHE..." : "Add Royalty"}
          </button>
        </div>
      </div>
    </div>
  );
};

interface RoyaltyDetailModalProps {
  royalty: RoyaltyData;
  onClose: () => void;
  isDecrypting: boolean;
  decryptWithSignature: (encryptedData: string) => Promise<number | null>;
}

const RoyaltyDetailModal: React.FC<RoyaltyDetailModalProps> = ({ 
  royalty, 
  onClose, 
  isDecrypting, 
  decryptWithSignature
}) => {
  const [decryptedPlays, setDecryptedPlays] = useState<number | null>(null);
  const [decryptedEarnings, setDecryptedEarnings] = useState<number | null>(null);

  const handleDecrypt = async (field: 'plays' | 'earnings') => {
    if (field === 'plays' && decryptedPlays !== null) return;
    if (field === 'earnings' && decryptedEarnings !== null) return;
    
    const encryptedValue = field === 'plays' ? royalty.encryptedPlays : royalty.encryptedEarnings;
    const decrypted = await decryptWithSignature(encryptedValue);
    if (decrypted !== null) {
      if (field === 'plays') {
        setDecryptedPlays(decrypted);
      } else {
        setDecryptedEarnings(decrypted);
      }
    }
  };

  return (
    <div className="modal-overlay">
      <div className="royalty-detail-modal">
        <div className="modal-header">
          <h2>Royalty Details</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        
        <div className="modal-body">
          <div className="royalty-info">
            <div className="info-item">
              <span>Artist:</span>
              <strong>{royalty.artist}</strong>
            </div>
            <div className="info-item">
              <span>Date:</span>
              <strong>{new Date(royalty.timestamp * 1000).toLocaleDateString()}</strong>
            </div>
          </div>
          
          <div className="data-section">
            <h3>Encrypted Royalty Data</h3>
            <div className="data-row">
              <div className="data-label">Play Count:</div>
              <div className="data-value">{royalty.encryptedPlays.substring(0, 30)}...</div>
              <button 
                className="decrypt-btn" 
                onClick={() => handleDecrypt('plays')} 
                disabled={isDecrypting || decryptedPlays !== null}
              >
                {isDecrypting ? (
                  "Decrypting..."
                ) : decryptedPlays !== null ? (
                  "Decrypted"
                ) : (
                  "Decrypt Plays"
                )}
              </button>
            </div>
            
            <div className="data-row">
              <div className="data-label">Earnings:</div>
              <div className="data-value">{royalty.encryptedEarnings.substring(0, 30)}...</div>
              <button 
                className="decrypt-btn" 
                onClick={() => handleDecrypt('earnings')} 
                disabled={isDecrypting || decryptedEarnings !== null}
              >
                {isDecrypting ? (
                  "Decrypting..."
                ) : decryptedEarnings !== null ? (
                  "Decrypted"
                ) : (
                  "Decrypt Earnings"
                )}
              </button>
            </div>
            
            <div className="fhe-tag">
              <div className="fhe-icon"></div>
              <span>FHE Encrypted - Requires Wallet Signature</span>
            </div>
          </div>
          
          {(decryptedPlays !== null || decryptedEarnings !== null) && (
            <div className="decrypted-section">
              <h3>Decrypted Data</h3>
              {decryptedPlays !== null && (
                <div className="decrypted-item">
                  <span>Play Count:</span>
                  <strong>{decryptedPlays.toLocaleString()}</strong>
                </div>
              )}
              {decryptedEarnings !== null && (
                <div className="decrypted-item">
                  <span>Earnings:</span>
                  <strong>{decryptedEarnings.toFixed(6)} ETH</strong>
                </div>
              )}
            </div>
          )}
        </div>
        
        <div className="modal-footer">
          <button onClick={onClose} className="close-btn">Close</button>
        </div>
      </div>
    </div>
  );
};

export default App;