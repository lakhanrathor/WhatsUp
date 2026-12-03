const mongoose =
require("mongoose");

const userSchema =
new mongoose.Schema({

    username:{
        type:String,
        required:true
    },

    email:{
        type:String,
        required:true,
        unique:true
    },

    /**
     * bcrypt of the *auth secret* the browser derives from the password
     * (PBKDF2). For accounts created before that split it is bcrypt of the raw
     * password, and it is upgraded transparently on the next sign-in.
     */
    password:{
        type:String,
        required:true
    },

    /**
     * Salt for the client-side auth-secret derivation. Must be readable before
     * sign-in (the browser needs it to derive the credential), which is why it
     * has its own lookup endpoint. Null means "legacy account, still sends the
     * raw password".
     */
    authSalt:{
        type:String,
        default:null,
        select:false
    },

    authIterations:{
        type:Number,
        default:null,
        select:false
    },

    authVersion:{
        type:Number,
        default:0
    },

    /**
     * When this address was proved by an emailed code. Null on accounts created
     * before verification existed — sign-in deliberately doesn't check it, so
     * those accounts keep working.
     */
    emailVerifiedAt:{
        type:Date,
        default:null
    },

    profilePic:{
    type:String,
    default:"/images/default-avatar.png"
},

    /* ---------------------------------------------------------------
       End-to-end encryption identity.

       publicKey is public by design — other members need it to address
       messages to this user. Everything else is the user's private key
       sealed with a PBKDF2 key derived from their password, so it is
       useless to anyone (including this server) without that password.
       It is only ever returned to the owner, on login.
    ---------------------------------------------------------------- */

    publicKey:{
        type:String,
        default:null
    },

    encryptedPrivateKey:{
        type:String,
        default:null,
        // Never leaks through a stray .find() or populate().
        select:false
    },

    keySalt:{
        type:String,
        default:null,
        select:false
    },

    keyIv:{
        type:String,
        default:null,
        select:false
    },

    kdfIterations:{
        type:Number,
        default:null,
        select:false
    },

    keyAlgorithm:{
        type:String,
        default:null
    },

    cryptoVersion:{
        type:Number,
        default:0
    },

    keyCreatedAt:{
        type:Date,
        default:null
    },

    /** Firebase Cloud Messaging tokens, one per installed Android app. */
    pushTokens:{
        type:[String],
        default:[],
        select:false
    },

    /** The subset of pushTokens whose app rings natively for calls (v1.0.4+). */
    ringTokens:{
        type:[String],
        default:[],
        select:false
    }

});

module.exports =
mongoose.model(
    "User",
    userSchema
);
