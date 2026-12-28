// Standard lists an administrator can load in one click. Loading is idempotent: names that exist (any letter case) are skipped.
// shortcut: hand-picked freight towns, not every town in India, so add a missing place from Places > New place.

export const STATES = [
  'Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand',
  'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland',
  'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
] as const;

const BY_STATE: Record<string, string> = {
  'Andaman and Nicobar Islands': 'Port Blair',
  'Andhra Pradesh': 'Visakhapatnam,Vijayawada,Guntur,Nellore,Kurnool,Rajahmundry,Tirupati,Kakinada,Anantapur,Kadapa,Ongole,Eluru,Machilipatnam,Chittoor,Srikakulam',
  'Arunachal Pradesh': 'Itanagar,Naharlagun,Pasighat',
  'Assam': 'Guwahati,Silchar,Dibrugarh,Jorhat,Nagaon,Tinsukia,Tezpur,Bongaigaon,Dhubri,Sivasagar',
  'Bihar': 'Patna,Gaya,Bhagalpur,Muzaffarpur,Purnia,Darbhanga,Arrah,Begusarai,Katihar,Munger,Chhapra,Bihar Sharif,Samastipur,Hajipur',
  'Chandigarh': 'Chandigarh',
  'Chhattisgarh': 'Raipur,Bhilai,Bilaspur,Korba,Durg,Raigarh,Rajnandgaon,Jagdalpur,Ambikapur',
  'Dadra and Nagar Haveli and Daman and Diu': 'Silvassa,Daman,Diu',
  'Delhi': 'Delhi,New Delhi,Narela,Bawana,Okhla,Mundka',
  'Goa': 'Panaji,Margao,Vasco da Gama,Mapusa,Ponda',
  'Gujarat': 'Ahmedabad,Surat,Vadodara,Rajkot,Bhavnagar,Jamnagar,Gandhinagar,Junagadh,Anand,Bharuch,Morbi,Mehsana,Nadiad,Surendranagar,Gandhidham,Bhuj,Mundra,Kandla,Vapi,Valsad,Ankleshwar,Navsari,Palanpur,Porbandar,Veraval,Godhra,Himmatnagar,Amreli,Sanand,Halol,Dahej',
  'Haryana': 'Gurugram,Faridabad,Panipat,Ambala,Yamunanagar,Rohtak,Hisar,Karnal,Sonipat,Panchkula,Bhiwani,Sirsa,Bahadurgarh,Jind,Kaithal,Rewari,Palwal,Kundli,Manesar,Dharuhera,Narnaul,Fatehabad,Hansi,Thanesar,Kurukshetra',
  'Himachal Pradesh': 'Shimla,Solan,Baddi,Mandi,Dharamshala,Kullu,Una,Hamirpur,Nahan,Paonta Sahib,Parwanoo',
  'Jammu and Kashmir': 'Srinagar,Jammu,Anantnag,Baramulla,Udhampur,Kathua,Sopore,Samba',
  'Jharkhand': 'Ranchi,Jamshedpur,Dhanbad,Bokaro Steel City,Deoghar,Hazaribagh,Giridih,Ramgarh,Phusro,Medininagar,Chaibasa,Adityapur',
  'Karnataka': 'Bengaluru,Mysuru,Hubballi,Dharwad,Mangaluru,Belagavi,Kalaburagi,Ballari,Vijayapura,Shivamogga,Tumakuru,Davanagere,Raichur,Bidar,Hosapete,Hassan,Udupi,Mandya,Chitradurga,Bagalkot,Kolar,Hoskote,Nelamangala',
  'Kerala': 'Thiruvananthapuram,Kochi,Kozhikode,Thrissur,Kollam,Kannur,Alappuzha,Palakkad,Malappuram,Kottayam,Kasaragod,Pathanamthitta,Idukki,Ernakulam,Angamaly',
  'Ladakh': 'Leh,Kargil',
  'Lakshadweep': 'Kavaratti',
  'Madhya Pradesh': 'Indore,Bhopal,Jabalpur,Gwalior,Ujjain,Sagar,Dewas,Satna,Ratlam,Rewa,Katni,Singrauli,Burhanpur,Khandwa,Morena,Bhind,Chhindwara,Guna,Shivpuri,Vidisha,Mandsaur,Neemuch,Pithampur,Itarsi,Hoshangabad,Betul,Seoni,Damoh,Sehore',
  'Maharashtra': 'Mumbai,Pune,Nagpur,Nashik,Thane,Aurangabad,Solapur,Kolhapur,Amravati,Navi Mumbai,Sangli,Jalgaon,Akola,Latur,Dhule,Ahmednagar,Chandrapur,Parbhani,Nanded,Satara,Bhiwandi,Vasai-Virar,Kalyan,Panvel,Taloja,Ratnagiri,Wardha,Yavatmal,Beed,Jalna,Osmanabad,Gondia,Bhandara,Ichalkaranji,Malegaon,Sindhudurg,Chakan,Ranjangaon,Jawaharlal Nehru Port,Nhava Sheva,Khopoli,Mahad,Pen',
  'Manipur': 'Imphal,Thoubal,Churachandpur',
  'Meghalaya': 'Shillong,Tura,Jowai,Byrnihat',
  'Mizoram': 'Aizawl,Lunglei,Champhai',
  'Nagaland': 'Kohima,Dimapur,Mokokchung',
  'Odisha': 'Bhubaneswar,Cuttack,Rourkela,Berhampur,Sambalpur,Puri,Balasore,Bhadrak,Baripada,Jharsuguda,Jeypore,Angul,Paradip,Kalinganagar,Jajpur,Rayagada,Koraput,Dhenkanal',
  'Puducherry': 'Puducherry,Karaikal,Yanam,Mahe',
  'Punjab': 'Ludhiana,Amritsar,Jalandhar,Patiala,Bathinda,Mohali,Pathankot,Hoshiarpur,Batala,Moga,Abohar,Malerkotla,Khanna,Phagwara,Muktsar,Barnala,Firozpur,Kapurthala,Sangrur,Rajpura,Mandi Gobindgarh,Fazilka,Gurdaspur,Ropar,Zirakpur,Fatehgarh Sahib,Nabha,Samana',
  'Rajasthan': 'Jaipur,Jodhpur,Kota,Bikaner,Ajmer,Udaipur,Bhilwara,Alwar,Bharatpur,Sikar,Pali,Sri Ganganagar,Tonk,Kishangarh,Beawar,Hanumangarh,Dholpur,Gangapur City,Sawai Madhopur,Churu,Jhunjhunu,Barmer,Nagaur,Chittorgarh,Banswara,Bhiwadi,Neemrana,Behror,Abu Road,Jaisalmer,Dausa,Bundi,Rajsamand',
  'Sikkim': 'Gangtok,Namchi,Singtam,Rangpo',
  'Tamil Nadu': 'Chennai,Coimbatore,Madurai,Tiruchirappalli,Salem,Tirunelveli,Tiruppur,Erode,Vellore,Thoothukudi,Dindigul,Thanjavur,Hosur,Nagercoil,Kanchipuram,Karur,Cuddalore,Kumbakonam,Namakkal,Sivakasi,Tiruvannamalai,Pollachi,Krishnagiri,Sriperumbudur,Oragadam,Gummidipoondi,Ranipet,Ambur,Pudukkottai,Virudhunagar,Ooty',
  'Telangana': 'Hyderabad,Warangal,Nizamabad,Karimnagar,Khammam,Ramagundam,Mahbubnagar,Nalgonda,Adilabad,Suryapet,Siddipet,Medak,Sangareddy,Patancheru,Secunderabad,Zaheerabad,Kothagudem',
  'Tripura': 'Agartala,Udaipur Tripura,Dharmanagar',
  'Uttar Pradesh': 'Lucknow,Kanpur,Ghaziabad,Agra,Varanasi,Meerut,Prayagraj,Bareilly,Aligarh,Moradabad,Saharanpur,Gorakhpur,Noida,Greater Noida,Firozabad,Jhansi,Muzaffarnagar,Mathura,Rampur,Shahjahanpur,Farrukhabad,Ayodhya,Hapur,Etawah,Mirzapur,Bulandshahr,Sambhal,Amroha,Hardoi,Fatehpur,Raebareli,Orai,Sitapur,Bahraich,Modinagar,Unnao,Jaunpur,Lakhimpur,Hathras,Banda,Pilibhit,Barabanki,Khurja,Gonda,Mainpuri,Lalitpur,Etah,Deoria,Sultanpur,Azamgarh,Bijnor,Basti,Chandausi,Ballia,Dadri,Sikandrabad,Jewar',
  'Uttarakhand': 'Dehradun,Haridwar,Roorkee,Haldwani,Rudrapur,Kashipur,Rishikesh,Kotdwar,Pantnagar,Sitarganj,Selaqui,Nainital,Pithoragarh,Almora',
  'West Bengal': 'Kolkata,Howrah,Durgapur,Asansol,Siliguri,Bardhaman,Malda,Baharampur,Habra,Kharagpur,Haldia,Raiganj,Krishnanagar,Jalpaiguri,Cooch Behar,Bankura,Purulia,Midnapore,Barasat,Dankuni,Kalyani,Santragachi,Balurghat,Darjeeling',
};

export const STANDARD_PLACES: { name: string; state: string }[] = Object.entries(BY_STATE).flatMap(([state, cities]) => cities.split(',').map((name) => ({ name, state })));

// Body types a transporter commonly offers; the Administrator can add or archive entries under Truck types.
export const STANDARD_TRUCK_TYPES = [
  'Tata Ace (Chhota Hathi)', 'Pickup 8ft', 'Bolero Pickup', 'Eicher 14ft', 'Eicher 17ft', 'Eicher 19ft', 'Truck 20ft', 'Truck 22ft', 'Truck 24ft',
  'Container 20ft', 'Container 32ft SXL', 'Container 32ft MXL', 'Container 40ft', 'Open Body 10 wheeler', 'Open Body 12 wheeler', 'Open Body 14 wheeler',
  'Trailer 40ft', 'Flatbed Trailer', 'Low Bed Trailer', 'Tanker', 'Tipper', 'Refrigerated Truck',
];
